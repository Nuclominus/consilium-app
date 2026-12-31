import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { slug } from "../materials/materials.js";
import type { Material } from "../materials/materials.js";
import type { SeriesRun } from "./series.js";
import { writeFileAtomic } from "../storage/json-file.js";
import type { ProjectPack } from "../project/pack.js";
import type { BranchOrigin, ConsiliumResult } from "../orchestrator/orchestrator.js";
import type { Panel } from "../config/schema.js";
import { withChartTables } from "../report/chart.js";

/** Creates `<root>/<YYYY-MM-DD-HHmm>-<slug>/`, the agents' working directory. */
export async function createSessionDir(root: string, question: string, now = new Date()): Promise<string> {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  const base = path.resolve(root, `${stamp}-${slug(question, 50)}`);
  let dir = base;
  for (let i = 2; ; i++) {
    try {
      await mkdir(dir, { recursive: false });
      return dir;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") dir = `${base}-${i}`;
      else if ((e as NodeJS.ErrnoException).code === "ENOENT") await mkdir(path.dirname(dir), { recursive: true });
      else throw e;
    }
  }
}

export interface SessionRecord {
  question: string;
  panel: Panel;
  materials: Material[];
  result: ConsiliumResult;
  /** Scenario id, so viewers can show it without the YAML. */
  scenario?: string;
  /** Project context packs, one per space (or one from `ask --project`). */
  packs?: ProjectPack[];
  /** Older transcripts: a single pack. */
  pack?: ProjectPack;
  /** The space the chat belongs to (web UI). */
  space?: string;
  /** An outside agent that started the session (MCP), e.g. "Claude Code". */
  requestedBy?: string;
  /** Its files were named by an outside agent. Every branch tells yes or no, since the session it grew from may be deleted. */
  noSecrets?: boolean;
  /** The evaluation run the session belongs to. */
  evalRun?: string;
  /** Pinned to the top of the sidebar (web UI). */
  pinned?: boolean;
  /** Scripted demo agents ran it, so questions after the report must not go to real ones. */
  demo?: boolean;
  /** Set for a run of a recurring consilium. */
  series?: SeriesRun;
  /** Set for a "what if" branch of another session. */
  parent?: BranchOrigin;
  /** Why the consilium never got to the discussion: the result is empty then. */
  failure?: string;
}

export async function saveSession(dir: string, rec: SessionRecord, report: string): Promise<{ transcript: string; report: string }> {
  await writeDossierFiles(dir, rec);
  const transcript = path.join(dir, "transcript.json");
  const reportFile = path.join(dir, "report.md");
  await writeFileAtomic(transcript, JSON.stringify(rec, null, 2));
  await writeFileAtomic(reportFile, report);
  return { transcript, report: reportFile };
}

/**
 * Writes each Deep Research dossier to research/<seat>.md, with its sources and the steps of the
 * research, and records the file on the dossier. The transcript keeps the full text as well.
 */
export async function writeDossierFiles(dir: string, rec: SessionRecord): Promise<void> {
  const dossiers = rec.result.dossiers ?? [];
  if (!dossiers.length) return;
  await mkdir(path.join(dir, "research"), { recursive: true });
  const used = new Set<string>();
  for (const d of dossiers) {
    let name = slug(d.seat, 40) || "seat";
    for (let i = 2; used.has(name); i++) name = `${slug(d.seat, 40) || "seat"}-${i}`;
    used.add(name);
    const file = `research/${name}.md`;
    await writeFile(path.join(dir, file), dossierMarkdown(rec, d));
    d.file = file;
  }
}

type Dossier = NonNullable<ConsiliumResult["dossiers"]>[number];

function dossierMarkdown(rec: SessionRecord, d: Dossier): string {
  const p = dossierParts(rec, d);
  // Charts are drawn by the app; in the Markdown file their numbers also stand as tables.
  return [p.header, withChartTables(d.text.trim()), p.footer].join("\n");
}

/** The steps a participant took during its research turn: search and fetch titles, in order, once each. */
export function dossierSteps(rec: SessionRecord, seat: string): string[] {
  const turn = rec.result.turns.find((t) => t.seat === seat && t.kind === "research");
  const steps = new Map<string, string>();
  for (const e of turn?.events ?? []) if (e.type === "tool_call" && e.title) steps.set(e.id, e.title);
  return [...steps.values()];
}

/** A research helper (subagent) the participant started, as the dossier window lists it. */
export interface ResearchHelper {
  title: string;
  /** Steps it took; only known for sessions recorded with the parent of each step. */
  steps?: number;
  /** From its start to its end; only known for sessions recorded with step times. */
  ms?: number;
  ok: boolean;
}

/** A participant's research in a few lines: its helpers and what kinds of steps it took. */
export interface ResearchOverview {
  helpers: ResearchHelper[];
  /** Every step but the helper calls themselves (their own steps included): web searches, opened pages, project files, the rest. */
  counts: { search: number; pages: number; files: number; other: number };
  total: number;
}

/** Bookkeeping calls that Claude also reports with kind "think" but that are not helpers. */
const NOT_A_HELPER = /^(Update TODOs|Create task|Update task|List tasks|Get task|Report \d* ?findings?|Compact)/i;

export function researchOverview(rec: SessionRecord, seat: string): ResearchOverview {
  const turn = rec.result.turns.find((t) => t.seat === seat && t.kind === "research");
  type Call = { title: string; kind: string; tool?: string; parent?: string; status: string; first?: number; last?: number };
  const calls = new Map<string, Call>();
  for (const e of turn?.events ?? []) {
    if (e.type !== "tool_call") continue;
    const c = calls.get(e.id) ?? { title: "", kind: "other", status: "" };
    if (e.title) c.title = e.title;
    if (e.kind && e.kind !== "other") c.kind = e.kind;
    if (e.tool) c.tool = e.tool;
    if (e.parent) c.parent = e.parent;
    if (e.status) c.status = e.status;
    if (e.at) {
      c.first ??= e.at;
      c.last = e.at;
    }
    calls.set(e.id, c);
  }
  const isHelper = (c: Call) => (c.tool ? c.tool === "Agent" || c.tool === "Task" : c.kind === "think" && !!c.title && !NOT_A_HELPER.test(c.title));
  const helpers: ResearchHelper[] = [];
  const counts = { search: 0, pages: 0, files: 0, other: 0 };
  const recorded = [...calls.values()].some((c) => c.parent);
  for (const [id, c] of calls) {
    if (isHelper(c)) {
      const done = c.status === "completed" || c.status === "failed";
      helpers.push({
        title: c.title.replace(/\s+\((low|medium|high|xhigh|max) effort\)$/, ""),
        ...(recorded ? { steps: [...calls.values()].filter((x) => x.parent === id).length } : {}),
        ...(done && c.first && c.last && c.last > c.first ? { ms: c.last - c.first } : {}),
        ok: c.status !== "failed",
      });
      continue;
    }
    if (c.tool === "WebSearch" || /^(Search "|Web search|Google ?Search)/i.test(c.title) || (c.kind === "search" && /\bweb\b/i.test(c.title))) counts.search++;
    else if (c.kind === "fetch") counts.pages++;
    else if (c.kind === "read" || c.kind === "search") counts.files++;
    else counts.other++;
  }
  return { helpers, counts, total: calls.size };
}

/**
 * What research/<seat>.md holds around the dossier itself: a header (who, the question, duration)
 * and a footer (sources, steps). The dossier window shows those apart, so it strips them from the file.
 */
export function dossierParts(rec: SessionRecord, d: Dossier): { header: string; footer: string } {
  const seat = rec.result.seats.find((s) => s.id === d.seat);
  const steps = dossierSteps(rec, d.seat);
  const who = seat ? `Учасник ${seat.label}: ${seat.role.title} (${seat.provider}${(seat.usedModel ?? seat.model) ? `, ${seat.usedModel ?? seat.model}` : ""})` : d.seat;
  const header = [`# Досьє Deep Research: ${who}`, "", `**Питання:** ${rec.question}`, "", `Тривалість: ${Math.round(d.durationMs / 60_000)} хв · джерел: ${d.sources.length}`, ""].join("\n");
  const footer = [
    "",
    ...(d.sources.length ? ["## Джерела", "", ...d.sources.map((s) => `- ${s}`), ""] : []),
    ...(steps.length ? ["## Хід дослідження", "", ...steps.map((s) => `- ${s}`), ""] : []),
  ].join("\n");
  return { header, footer };
}
