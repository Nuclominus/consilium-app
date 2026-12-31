import { copyFile, mkdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { AgentFactory } from "../agents/factory.js";
import { checkScenario, ConfigError, loadPanel, loadRole, loadScenario, USER_DIR, type ConfigDirs } from "../config/load.js";
import { PanelSchema, type Depth, type Panel, type ParticipantSpec, type Role, type Scenario } from "../config/schema.js";
import { chatGuard, type LeftOut, prepareMaterials, previousSource, type Material } from "../materials/materials.js";
import { ownTurns, runConsilium, type BranchOrigin, type ConsiliumResult, type ProgressEvent, type RunOptions, type StopControl } from "../orchestrator/orchestrator.js";
import type { ProjectIndex } from "../project/indexer.js";
import { buildPack, type ProjectPack } from "../project/pack.js";
import type { Selection } from "../project/selection.js";
import { appendLedger } from "../usage/ledger.js";
import { renderReport } from "./report.js";
import { writeFileAtomic } from "../storage/json-file.js";
import type { SeriesRun } from "./series.js";
import { claimSession, type Claim } from "./owner.js";
import { createSessionDir, saveSession, writeDossierFiles, type SessionRecord } from "./store.js";

export const LEDGER = path.join(USER_DIR, "ledger.jsonl");

/** What a person asks for, from the CLI or the web UI. */
export interface SessionRequest {
  question: string;
  panel: string;
  scenario?: string;
  files?: string[];
  /** Uploaded files or folders (web UI): absolute path plus the name the person sees. */
  uploaded?: { path: string; label: string }[];
  urls?: string[];
  rounds?: number;
  language?: string;
  transport?: "acp" | "headless";
  /** Model per participant id; "@moderator" sets the moderator's. */
  models?: Record<string, string>;
  /** Replaces the panel's participants (the panel menu's own line-up). */
  participants?: ParticipantSpec[];
  /** Replaces the panel's moderator, with its fallback. */
  moderator?: Panel["moderator"];
  /** Show which model wrote which answer during critique; anonymous by default. */
  anonymous?: boolean;
  depth?: Depth;
  /** The moderator may stop the discussion early; replaces the panel's choice (a scenario can still force it). */
  earlyStop?: boolean;
  /** Participant ids that run a Deep Research turn before round 1 ("all" for everyone); replaces the panel's choice. */
  research?: string[];
  /** Earlier sessions whose reports the participants get as context. */
  previous?: { id: string; report: string; question: string }[];
  /** Reviewed project context: copied into materials/project/ so every participant reads the same pack. */
  project?: { index: ProjectIndex; selection: Selection; budgetKb?: number; agentNotes?: boolean; assets?: boolean };
  /** The space this chat belongs to (web UI), kept in the transcript for grouping. */
  space?: string;
  /** Who started it from outside the app, e.g. "Claude Code" over MCP; absent for the person's own chats. */
  requestedBy?: string;
  /** The evaluation run it belongs to; the sidebar leaves such sessions out. */
  evalRun?: string;
  /** The panel as an earlier session used it, instead of loading `panel` by name. */
  resolvedPanel?: Panel;
  /** Project context packs built again from an earlier session's choice of files. */
  packs?: PackRequest[];
  /** The recurring consilium it is a run of. */
  series?: SeriesRun;
  /** `files` came from an outside agent, also when it no longer runs this session itself (a series): see MaterialsInput. */
  noSecrets?: boolean;
  onLeftOut?: (files: LeftOut[]) => void;
  /** It starts by itself later: nobody may be there to answer questions. */
  unattended?: boolean;
}

/** One reviewed pack per space, built when the person approves the context. */
export interface PackRequest {
  /** Folder name under materials/project/. */
  key: string;
  index: ProjectIndex;
  selection: Selection;
  budgetKb?: number;
  agentNotes?: boolean;
  assets?: boolean;
}

export interface PreparedSession {
  id: string;
  dir: string;
  question: string;
  panel: Panel;
  roles: Map<string, Role>;
  scenario?: Scenario;
  materials: Material[];
  packs: ProjectPack[];
  space?: string;
  requestedBy?: string;
  evalRun?: string;
  demo?: boolean;
  series?: SeriesRun;
  unattended?: boolean;
  noSecrets?: boolean;
  parent?: BranchOrigin;
}

/** Loads the panel, creates the session folder and copies the materials into it. */
export async function prepareSession(req: SessionRequest, outDir: string, dirs?: ConfigDirs): Promise<PreparedSession> {
  const { question } = req;
  if (!question.trim()) throw new Error("question is empty");
  const { panel, roles, scenario } = req.resolvedPanel ? await usePanel(req.resolvedPanel, dirs, req.scenario) : await loadPanel(req.panel, dirs, req.scenario);
  if (req.participants) {
    const checked = PanelSchema.safeParse({ ...panel, participants: req.participants });
    if (!checked.success) throw new ConfigError(checked.error.issues.map((i) => i.message).join("; "));
    panel.participants = checked.data.participants;
    for (const p of panel.participants) if (!roles.has(p.role)) roles.set(p.role, await loadRole(p.role, dirs));
    checkScenario(panel, scenario);
  }
  if (req.moderator) panel.moderator = { ...req.moderator };
  // Another line-up is not a run of the panel; where a panel is offered does not concern the session.
  if (req.participants || req.moderator) delete panel.id;
  delete panel.spaces;
  if (req.anonymous !== undefined) panel.anonymous_critique = req.anonymous;
  if (req.depth) panel.depth = req.depth;
  if (req.research) {
    if (req.research.includes("all")) req = { ...req, research: panel.participants.map((p) => p.id) };
    const research = req.research!;
    const unknown = research.filter((id) => !panel.participants.some((p) => p.id === id));
    if (unknown.length) throw new ConfigError(`no participant ${unknown.map((id) => `'${id}'`).join(", ")} in panel ${panel.name}`);
    for (const p of panel.participants) p.deep_research = research.includes(p.id) || undefined;
  }
  if (req.rounds !== undefined) panel.rounds.critique = req.rounds;
  if (req.earlyStop !== undefined) panel.rounds.early_stop = req.earlyStop;
  if (req.language) panel.language = req.language;
  if (req.transport) {
    panel.transport = req.transport;
    for (const p of panel.participants) p.transport = req.transport;
  }
  for (const [id, model] of Object.entries(req.models ?? {})) {
    if (id === "@moderator") {
      panel.moderator.model = model;
      continue;
    }
    const seat = panel.participants.find((p) => p.id === id);
    if (!seat) throw new Error(`no participant '${id}' in panel ${panel.name}`);
    seat.model = model;
  }
  const dir = await createSessionDir(outDir, question);
  try {
    return await fillSession(req, dir, { panel, roles, scenario });
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}

async function usePanel(resolved: Panel, dirs?: ConfigDirs, scenarioId = resolved.scenario): Promise<{ panel: Panel; roles: Map<string, Role>; scenario: Scenario }> {
  const panel = { ...structuredClone(resolved), scenario: scenarioId };
  const roles = new Map<string, Role>();
  for (const p of panel.participants) if (!roles.has(p.role)) roles.set(p.role, await loadRole(p.role, dirs));
  return { panel, roles, scenario: await loadScenario(scenarioId, dirs) };
}

/** Copies everything the participants read into the session's folder. */
async function fillSession(req: SessionRequest, dir: string, { panel, roles, scenario }: { panel: Panel; roles: Map<string, Role>; scenario: Scenario }): Promise<PreparedSession> {
  const { question } = req;
  const noSecrets = !!(req.noSecrets || req.requestedBy);
  const materials = await prepareMaterials(dir, { files: req.files ?? [], urls: req.urls ?? [], uploaded: req.uploaded, noSecrets, isChat: chatGuard(path.dirname(dir)), onLeftOut: req.onLeftOut });
  if (req.previous?.length) {
    const prevDir = path.join(dir, "materials", "previous-sessions");
    await mkdir(prevDir, { recursive: true });
    for (const p of req.previous) {
      const dest = path.join(prevDir, `${p.id}.md`);
      await copyFile(p.report, dest);
      materials.push({ path: path.relative(dir, dest), source: previousSource(p.question), kind: "file", bytes: (await stat(dest)).size, origin: "previous" });
    }
  }
  const packs: ProjectPack[] = [];
  if (req.project) {
    const built = await buildPack(dir, req.project.index, req.project.selection, { budgetKb: req.project.budgetKb, agentNotes: req.project.agentNotes, assets: req.project.assets });
    packs.push(built.pack);
    materials.push(...built.materials);
  }
  const prepared: PreparedSession = { id: path.basename(dir), dir, question, panel, roles, scenario, materials, packs, ...(req.space ? { space: req.space } : {}), ...(req.requestedBy ? { requestedBy: req.requestedBy } : {}), ...(req.evalRun ? { evalRun: req.evalRun } : {}), ...(req.series ? { series: req.series } : {}), ...(req.unattended ? { unattended: true } : {}), ...(noSecrets ? { noSecrets } : {}) };
  if (req.packs) await attachPacks(prepared, req.packs);
  return prepared;
}

/** Builds the reviewed packs into materials/project/<key>/ (one per space) and adds them to the materials. */
export async function attachPacks(s: PreparedSession, packs: PackRequest[]): Promise<void> {
  for (const p of packs) {
    const built = await buildPack(s.dir, p.index, p.selection, { budgetKb: p.budgetKb, agentNotes: p.agentNotes, assets: p.assets, dir: `materials/project/${p.key}` });
    s.packs.push(built.pack);
    s.materials.push(...built.materials);
  }
}

export interface RunHooks {
  createAgent: AgentFactory;
  onProgress?: (e: ProgressEvent) => void;
  askUser?: (round: number) => Promise<string | undefined>;
  chooseModel?: RunOptions["chooseModel"];
  /** Notes for the moderator only, taken just before the report. */
  moderatorNotes?: () => string[];
  stop?: StopControl;
  /** Usage ledger file; null to skip. */
  ledger?: string | null;
  /** Continue an interrupted run from its checkpoint (see `readCheckpoint`). */
  resume?: ConsiliumResult;
  /** The session is already marked as run by this process (`claimSession`); released when the run ends. */
  claim?: Claim;
}

/** checkpoint.json: everything needed to continue a run that did not finish. */
export interface Checkpoint {
  version: 1;
  prepared: Omit<PreparedSession, "roles"> & { roles: [string, Role][] };
  result: ConsiliumResult;
}

export const CHECKPOINT_FILE = "checkpoint.json";

/** The checkpoint of an unfinished run, or null. */
export async function readCheckpoint(dir: string): Promise<{ prepared: PreparedSession; result: ConsiliumResult } | null> {
  try {
    const c = JSON.parse(await readFile(path.join(dir, CHECKPOINT_FILE), "utf8")) as Checkpoint;
    if (c.version !== 1) return null;
    return { prepared: { ...c.prepared, dir, roles: new Map(c.prepared.roles) }, result: c.result };
  } catch {
    return null;
  }
}

const recordOf = (s: PreparedSession, result: ConsiliumResult): SessionRecord => ({ question: s.question, panel: s.panel, materials: s.materials, result, scenario: s.scenario?.id, ...(s.noSecrets !== undefined ? { noSecrets: s.noSecrets } : {}), ...(s.packs.length ? { packs: s.packs } : {}), ...(s.space ? { space: s.space } : {}), ...(s.requestedBy ? { requestedBy: s.requestedBy } : {}), ...(s.evalRun ? { evalRun: s.evalRun } : {}), ...(s.demo ? { demo: true } : {}), ...(s.series ? { series: s.series } : {}), ...(s.parent ? { parent: s.parent } : {}) });

/** Saves a session that ended before the discussion began, so it stays in the list with its reason. */
export async function saveUnstarted(s: PreparedSession, failure: string, known: { startedAt: string; stopped?: boolean; seats?: ConsiliumResult["seats"]; dropped?: ConsiliumResult["dropped"] }): Promise<void> {
  const { provider, model } = s.panel.moderator;
  const result: ConsiliumResult = {
    seats: known.seats ?? [],
    moderator: { provider, model, usedFallback: false },
    rounds: [],
    turns: [],
    dropped: known.dropped ?? [],
    stoppedEarly: null,
    ...(known.stopped ? { stoppedByUser: { round: 0, summarized: false } } : {}),
    userNotes: [],
    report: null,
    startedAt: known.startedAt,
    finishedAt: new Date().toISOString(),
  };
  await writeFileAtomic(path.join(s.dir, "transcript.json"), JSON.stringify({ ...recordOf(s, result), failure } satisfies SessionRecord, null, 2));
}

/** Runs the consilium and saves transcript.json, report.md and the usage ledger line. */
export async function runSession(s: PreparedSession, hooks: RunHooks): Promise<{ result: ConsiliumResult; transcript: string; report: string }> {
  const claim = hooks.claim ?? (await claimSession(s.dir));
  if (!claim) throw new Error("another Consilium process runs this session");
  const startedAt = new Date().toISOString();
  let seats: ConsiliumResult["seats"] = [];
  const dropped: ConsiliumResult["dropped"] = [];
  const onProgress = (e: ProgressEvent) => {
    if (e.type === "starting") seats = e.seats;
    if (e.type === "dropped") dropped.push({ seat: e.seat, reason: e.reason });
    hooks.onProgress?.(e);
  };
  try {
    return await runClaimed(s, { ...hooks, onProgress });
  } catch (e) {
    if (!(await readCheckpoint(s.dir))) await saveUnstarted(s, e instanceof Error ? e.message : String(e), { startedAt, seats, dropped }).catch(() => {});
    throw e;
  } finally {
    await claim.release();
  }
}

async function runClaimed(s: PreparedSession, hooks: RunHooks): Promise<{ result: ConsiliumResult; transcript: string; report: string }> {
  let writes: Promise<void> = Promise.resolve();
  const result = await runConsilium({
    question: s.question,
    panel: s.panel,
    roles: s.roles,
    scenario: s.scenario,
    materials: s.materials,
    workdir: s.dir,
    createAgent: hooks.createAgent,
    onProgress: hooks.onProgress,
    askUser: hooks.askUser,
    chooseModel: hooks.chooseModel,
    moderatorNotes: hooks.moderatorNotes,
    stop: hooks.stop,
    ...(hooks.resume ? { resume: hooks.resume } : {}),
    ...(s.parent ? { parent: s.parent } : {}),
    ...(s.series?.previous ? { previousRun: s.series.previous } : {}),
    // Checkpoints are written one after another, so a slow write never lands after a newer one.
    onCheckpoint: (partial) => {
      const c: Checkpoint = { version: 1, prepared: { ...s, roles: [...s.roles] }, result: partial };
      writes = writes.then(() => writeFileAtomic(path.join(s.dir, CHECKPOINT_FILE), JSON.stringify(c))).catch(() => {});
    },
  }).finally(() => writes);
  const record = recordOf(s, result);
  // Dossier files first, so the report can point to them.
  await writeDossierFiles(s.dir, record);
  const report = renderReport({ question: s.question, panel: s.panel, materials: s.materials, result, scenario: s.scenario, packs: s.packs, parent: s.parent });
  const files = await saveSession(s.dir, record, report);
  // The run finished: there is nothing to continue.
  await rm(path.join(s.dir, CHECKPOINT_FILE), { force: true });
  const ledger = hooks.ledger === undefined ? LEDGER : hooks.ledger;
  if (ledger) await appendLedger(ledger, s.id, ownTurns(result, s.parent)).catch(() => {});
  return { result, ...files };
}
