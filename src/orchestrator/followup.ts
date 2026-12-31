import type { AgentEvent, AgentTurnResult, TurnTokens } from "../agents/acp-agent.js";
import type { ConsiliumAgent } from "../agents/agent.js";
import type { AgentFactory } from "../agents/factory.js";
import { PROVIDERS } from "../agents/providers.js";
import type { Panel, Scenario } from "../config/schema.js";
import { attachmentsFor } from "../materials/attachments.js";
import type { Material } from "../materials/materials.js";
import { followUpPrompt, moderatorFollowUpPreamble, participantFollowUpPreamble, type PeerPosition } from "../prompts/builder.js";
import { parsePosition, stripJsonBlock } from "../prompts/position.js";
import { discussionView, peerTitle, seatInstructions, type ConsiliumResult } from "./orchestrator.js";

export const MODERATOR = "moderator";

/** A question the person asked one participant, or the moderator, after the report. */
export interface FollowUp {
  id: string;
  /** Seat id, or "moderator". */
  seat: string;
  question: string;
  askedAt: string;
  /** Absent while the agent answers, and after a failure. */
  answer?: string;
  error?: string;
  durationMs?: number;
  tokens?: TurnTokens;
  /** The model that answered, when the agent told it. */
  model?: string;
  /** The ACP session that answered, for the next question to the same seat. */
  sessionId?: string;
  /** The agent continued its own session; otherwise it got the discussion back in a new one. */
  resumed?: boolean;
}

/** Whom the person can ask: everyone who gave at least one answer, and the moderator. */
export function askableSeats(result: ConsiliumResult): string[] {
  if (!result.rounds.length) return [];
  return [...result.seats.filter((s) => result.rounds.some((r) => r.positions[s.id])).map((s) => s.id), MODERATOR];
}

/** Finds a seat by its id, letter or role title; null when it is unknown, ambiguous or gave no answer. */
export function findSeat(result: ConsiliumResult, ref: string): string | null {
  const askable = askableSeats(result);
  if (askable.includes(ref)) return ref;
  const want = ref.trim().toLowerCase();
  const seats = result.seats.filter((s) => askable.includes(s.id));
  for (const key of [(s: (typeof seats)[number]) => s.id, (s: (typeof seats)[number]) => s.label, (s: (typeof seats)[number]) => s.role.title]) {
    const hits = seats.filter((s) => key(s).toLowerCase() === want);
    if (hits.length) return hits.length === 1 ? hits[0]!.id : null;
  }
  return want === MODERATOR && askable.includes(MODERATOR) ? MODERATOR : null;
}

export type FollowUpAnswer = Pick<FollowUp, "answer" | "error" | "durationMs" | "tokens" | "model" | "sessionId" | "resumed">;

/**
 * Asks one participant or the moderator a question about a finished consilium. The agent
 * continues its own ACP session when it can; otherwise a new session first gets the seat's
 * own turns, the others' positions and the report. One turn, nothing else runs again.
 */
export async function askSeat(opts: {
  seat: string;
  ask: string;
  /** The consilium's question. */
  question: string;
  panel: Panel;
  scenario?: Scenario;
  materials: Material[];
  result: ConsiliumResult;
  /** Sent as it is instead of the question. */
  prompt?: string;
  /** Questions asked before this one, oldest first. */
  earlier: FollowUp[];
  createAgent: AgentFactory;
  workdir: string;
  onEvent?: (e: AgentEvent) => void;
}): Promise<FollowUpAnswer> {
  const { panel, result, scenario } = opts;
  const seat = result.seats.find((s) => s.id === opts.seat);
  if (!seat && opts.seat !== MODERATOR) throw new Error(`no participant '${opts.seat}'`);
  const timeoutMs = (panel.turn_timeout || 600) * 1000;
  const answered = opts.earlier.filter((f) => f.seat === opts.seat && f.answer);
  const regeneratedAt = result.reportRegenerated?.at(-1) ?? "";
  const last = answered.filter((f) => seat || f.askedAt > regeneratedAt).at(-1);
  // A moderator stopped before the report has not seen the whole discussion: brief it anew.
  const saved = last?.sessionId ?? (seat || result.report ? result.sessions?.[opts.seat] : undefined);

  const open = async (resumeSessionId?: string): Promise<ConsiliumAgent> => {
    const agent = await opts.createAgent({
      name: opts.seat,
      provider: seat ? seat.provider : result.moderator.provider,
      model: seat ? seat.model : result.moderator.model,
      transport: seat && seat.transport !== "api" ? seat.transport : seat ? "acp" : panel.transport,
      workdir: opts.workdir,
      ...(seat ? { instructions: seatInstructions(seat, scenario) } : {}),
      ...(resumeSessionId ? { resumeSessionId } : {}),
    });
    try {
      await agent.start(Math.min(timeoutMs, 120_000));
      return agent;
    } catch (e) {
      await agent.close().catch(() => {});
      throw e;
    }
  };

  const send = (agent: ConsiliumAgent): Promise<AgentTurnResult> => {
    const knowsReport = agent.resumed && (!seat || answered.some((f) => f.sessionId === saved && f.askedAt > regeneratedAt));
    const prompt = opts.prompt ?? followUpPrompt({
      question: opts.ask,
      language: panel.language,
      seat: seat ? { label: seat.label, roleTitle: seat.role.title } : MODERATOR,
      ...(result.report && !knowsReport ? { report: result.report } : {}),
    });
    const attachments = seat && !agent.resumed ? attachmentsFor(opts.materials, opts.workdir) : [];
    return agent.send(agent.resumed ? prompt : preamble() + prompt, { timeoutMs, ...(attachments.length ? { attachments } : {}), ...(opts.onEvent ? { onEvent: opts.onEvent } : {}) });
  };

  const preamble = (): string => {
    const earlier = answered.map((f) => ({ question: f.question, answer: f.answer! }));
    if (!seat)
      return moderatorFollowUpPreamble({
        ...discussionView({
          question: opts.question,
          language: panel.language,
          scenario,
          seats: result.seats,
          rounds: result.rounds,
          dropped: result.dropped,
          userNotes: result.userNotes ?? [],
          moderatorNotes: result.moderatorNotes ?? [],
          dossiers: result.dossiers ?? [],
        }),
        earlier,
      });
    const latest = new Map<string, PeerPosition>();
    for (const r of result.rounds) for (const [id, p] of Object.entries(r.positions)) latest.set(id, p);
    // A round keeps the previous answer of a seat that gave none in it: show each answer once.
    const own = result.rounds.flatMap((r, i) => {
      const p = r.positions[seat.id];
      return p && p.text !== result.rounds[i - 1]?.positions[seat.id]?.text ? [{ round: r.round, text: p.text }] : [];
    });
    return participantFollowUpPreamble({
      question: opts.question,
      role: seat.role,
      seat: { label: seat.label, roleTitle: seat.role.title },
      materials: opts.materials,
      language: panel.language,
      scenario,
      stance: seat.stance,
      readsViaShell: PROVIDERS[seat.provider].sandboxedShell === true,
      own,
      peers: result.seats.filter((s) => s.id !== seat.id && latest.has(s.id)).map((s) => ({ ...latest.get(s.id)!, roleTitle: peerTitle(s, panel, scenario) })),
      ownDossier: result.dossiers?.find((d) => d.seat === seat.id)?.text,
      earlier,
    });
  };

  const started = Date.now();
  let agent: ConsiliumAgent;
  try {
    agent = await open(saved);
  } catch (e) {
    return { error: `failed to start: ${errMsg(e)}`, durationMs: Date.now() - started };
  }
  try {
    let r = await send(agent);
    if (!r.ok && agent.resumed && r.error?.kind === "unknown") {
      // The resumed session may be gone or broken on the provider's side: once more in a new one.
      await agent.close().catch(() => {});
      agent = await open();
      r = await send(agent);
    }
    const text = (parsePosition(r.text) ? stripJsonBlock(r.text) : r.text).trim();
    const about = {
      durationMs: Date.now() - started,
      ...(r.tokens ? { tokens: r.tokens } : {}),
      ...(agent.model ? { model: agent.model } : {}),
      resumed: !!agent.resumed,
    };
    if (!r.ok || !text) return { ...about, error: r.ok ? "empty answer" : `${r.error?.kind ?? "unknown"}: ${r.error?.message ?? ""}` };
    return { ...about, answer: text, ...(agent.sessionId ? { sessionId: agent.sessionId } : {}) };
  } catch (e) {
    return { error: errMsg(e), durationMs: Date.now() - started };
  } finally {
    await agent.close().catch(() => {});
  }
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
