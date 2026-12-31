import { cp, rm } from "node:fs/promises";
import path from "node:path";
import { checkScenario, ConfigError, type ConfigDirs, loadRole } from "../config/load.js";
import type { ParticipantSpec, Scenario } from "../config/schema.js";
import { type BranchLineup, type ConsiliumResult, type ModelChoice, moderatorModel, notesByRound, type Seat, seatLabel } from "../orchestrator/orchestrator.js";
import type { PreparedSession } from "./run.js";
import { seatColors } from "./seat-colors.js";
import { createSessionDir, type SessionRecord } from "./store.js";

/** A place at the branch's table: someone of the parent with their answers, or someone new. */
export type BranchSeat = { keep: string; color?: number } | ParticipantSpec;

export interface BranchRequest {
  /** The last round to keep; 0 is the opening round. */
  afterRound: number;
  /** The new condition; may be empty when the line-up changes. */
  note: string;
  /** Critique rounds to run after it. */
  rounds: number;
  /** Another line-up; absent: the parent's. */
  participants?: BranchSeat[];
  moderator?: ModelChoice;
}

/** The parent's discussion up to `afterRound`, as if it had been interrupted there and `gone` had never taken part. */
export function resultUpTo(r: ConsiliumResult, afterRound: number, now = new Date().toISOString(), gone: ReadonlySet<string> = new Set()): ConsiliumResult {
  const rounds = r.rounds
    .filter((x) => x.round <= afterRound)
    .map((x) => (gone.size ? { ...x, positions: Object.fromEntries(Object.entries(x.positions).filter(([id]) => !gone.has(id))) } : x));
  const present = rounds.at(-1)?.positions ?? {};
  const kept = (t: ConsiliumResult["turns"][number]) => !gone.has(t.seat) && t.round <= afterRound && t.kind !== "title" && t.kind !== "synthesis" && !(t.kind === "moderator_check" && t.round === afterRound);
  const turns = r.turns.filter(kept);
  const dossiers = r.dossiers?.filter((d) => !gone.has(d.seat));
  const researchApart = r.researchApart?.filter((id) => !gone.has(id));
  return {
    seats: r.seats.filter((s) => !gone.has(s.id)),
    moderator: r.moderator,
    rounds,
    ...(dossiers?.length ? { dossiers } : {}),
    turns,
    dropped: r.dropped.filter((d) => !present[d.seat] && !gone.has(d.seat)),
    ...(r.replacements ? { replacements: r.replacements.filter((x) => !gone.has(x.seat)).map((x) => ({ ...x, turn: r.turns.slice(0, x.turn).filter(kept).length })) } : {}),
    stoppedEarly: null,
    userNotes: [...notesByRound(r)].filter(([round]) => round <= afterRound).map(([, text]) => text),
    ...(r.moderatorNotes ? { moderatorNotes: r.moderatorNotes } : {}),
    // No ACP session ids: resuming one would bring back an agent that has seen the later rounds.
    ...(researchApart?.length ? { researchApart } : {}),
    report: null,
    startedAt: now,
    finishedAt: now,
  };
}

/** Who can sit in a branch that starts after this round: everyone who had not dropped out by then. */
export function seatsAfter(r: ConsiliumResult, afterRound: number): Seat[] {
  const present = r.rounds.find((x) => x.round === afterRound)?.positions ?? {};
  return r.seats.filter((s) => present[s.id] || !r.dropped.some((d) => d.seat === s.id));
}

const specOf = (s: Seat): ParticipantSpec => ({ id: s.id, provider: s.provider, role: s.role.id, ...(s.model ? { model: s.model } : {}), ...(s.stance ? { stance: s.stance } : {}) });

function freeId(wanted: string, taken: Set<string>): string {
  let id = wanted;
  for (let n = 2; taken.has(id); n++) id = `${wanted}-${n}`;
  taken.add(id);
  return id;
}

interface Table {
  /** The branch's seats; those who had dropped out before the branch stay at the end, for the record. */
  seats: Seat[];
  participants: ParticipantSpec[];
  left: Seat[];
  /** The next free letter: a letter that someone had is never given to another participant. */
  labels: number;
}

/** Seats the requested line-up; null when it is the parent's own. */
async function tableOf(rec: SessionRecord, req: BranchRequest, dirs?: ConfigDirs): Promise<Table | null> {
  if (!req.participants) return null;
  const { result, panel } = rec;
  const before = seatsAfter(result, req.afterRound);
  const taken = new Set(result.seats.map((s) => s.id));
  const kept = new Set<string>();
  let labels = rec.parent?.labels ?? result.seats.length;
  const seats: Seat[] = [];
  const participants: ParticipantSpec[] = [];
  for (const p of req.participants) {
    if ("keep" in p) {
      const seat = before.find((s) => s.id === p.keep);
      if (!seat || kept.has(p.keep)) throw new ConfigError(`no participant '${p.keep}' to keep after that round`);
      kept.add(seat.id);
      seats.push({ ...seat, ...(p.color !== undefined ? { color: p.color } : {}) });
      participants.push(panel.participants.find((x) => x.id === seat.id) ?? specOf(seat));
      continue;
    }
    const id = freeId(p.id, taken);
    seats.push({ id, label: seatLabel(labels++), provider: p.provider, ...(p.model ? { model: p.model } : {}), role: await loadRole(p.role, dirs), ...(p.stance ? { stance: p.stance } : {}), transport: p.transport ?? panel.transport, ...(p.color !== undefined ? { color: p.color } : {}) });
    participants.push({ ...p, id });
  }
  const left = before.filter((s) => !kept.has(s.id));
  if (!left.length && kept.size === seats.length) return null;
  const position = result.rounds.find((r) => r.round === req.afterRound)!.positions;
  if (![...kept].some((id) => position[id])) throw new ConfigError("at least one participant of this chat has to stay in the branch");
  const all = [...seats, ...result.seats.filter((s) => !before.includes(s))];
  const colors = seatColors(all);
  return {
    seats: all.map((s, i) => ({ ...s, color: colors[i]! })),
    participants: participants.map((p, i) => ({ ...p, color: colors[i]! })),
    left,
    labels,
  };
}

/** Creates the branch's own folder with the parent's materials; the parent stays as it is. */
export async function prepareBranch(parentDir: string, parent: SessionRecord, req: BranchRequest, scenario?: Scenario, dirs?: ConfigDirs): Promise<{ prepared: PreparedSession; result: ConsiliumResult }> {
  const { afterRound, note } = req;
  const rec = structuredClone(parent);
  const table = await tableOf(rec, req, dirs);
  const was = moderatorModel(rec.panel, rec.result);
  const moderator = req.moderator && (req.moderator.provider !== was.provider || (req.moderator.model ?? "") !== (was.model ?? "")) ? req.moderator : undefined;
  if (!note && !table && !moderator) throw new ConfigError("a branch needs a new condition or another line-up");

  const result = resultUpTo(rec.result, afterRound, undefined, new Set(table?.left.map((s) => s.id)));
  if (table) result.seats = table.seats;
  if (moderator && result.replacements) result.replacements = result.replacements.filter((x) => x.seat !== "moderator");
  const position = result.rounds.at(-1)!.positions;
  const joined = result.seats.filter((s) => !position[s.id] && !result.dropped.some((d) => d.seat === s.id)).map((s) => s.id);
  const lineup: BranchLineup | undefined =
    table || moderator || joined.length
      ? { joined, left: (table?.left ?? []).map((s) => ({ label: s.label, roleTitle: s.role.title, provider: s.provider, ...((s.usedModel ?? s.model) ? { model: s.usedModel ?? s.model } : {}) })), ...(moderator ? { moderatorWas: was } : {}) }
      : undefined;
  const labels = table?.labels ?? rec.parent?.labels;

  const panel = { ...rec.panel, rounds: { ...rec.panel.rounds, critique: afterRound + req.rounds }, ...(table ? { participants: table.participants } : {}), ...(moderator ? { moderator: { ...rec.panel.moderator, provider: moderator.provider, model: moderator.model } } : {}) };
  // Another line-up is not a run of the panel.
  if (table || moderator) delete panel.id;
  if (table && scenario) checkScenario(panel, scenario);

  const dir = await createSessionDir(path.dirname(parentDir), note || rec.question);
  try {
    await cp(path.join(parentDir, "materials"), path.join(dir, "materials"), { recursive: true }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
    });
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
  const prepared: PreparedSession = {
    id: path.basename(dir),
    dir,
    question: rec.question,
    panel,
    roles: new Map(result.seats.map((s) => [s.role.id, s.role])),
    ...(scenario ? { scenario } : {}),
    materials: rec.materials,
    packs: rec.packs ?? (rec.pack ? [rec.pack] : []),
    ...(rec.space ? { space: rec.space } : {}),
    ...(rec.demo ? { demo: true } : {}),
    parent: {
      id: path.basename(parentDir),
      afterRound,
      note,
      turns: result.turns.length,
      ...(lineup ? { lineup } : {}),
      ...(labels !== undefined ? { labels } : {}),
      main: { positions: Object.values(rec.result.rounds.at(-1)!.positions), report: rec.result.report },
    },
  };
  return { prepared, result };
}
