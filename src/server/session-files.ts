import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ConsiliumResult } from "../orchestrator/orchestrator.js";
import { withoutChartTables } from "../report/chart.js";
import { checkLinks, extractUrls, type LinksReport } from "../report/links.js";
import type { ResearchDossier, ResearchEntry } from "./session-types.js";
import { earliestRateLimits, latestRateLimits, type LimitSpend, limitsSpent, type ProviderRateLimits } from "./usage.js";
import { readFollowUps, withFollowUps } from "../session/followups.js";
import { dossierParts, researchOverview, type SessionRecord } from "../session/store.js";
import { oneAtATime, writeFileAtomic } from "../storage/json-file.js";

/** A reading of the start older than this is not a fair baseline: use the first one in the session instead. */
const STALE_LIMITS_MS = 15 * 60_000;

/** research/<seat>.md as store.ts names it: one plain file name, no folders. */
const RESEARCH_NAME = /^[\p{L}\p{N}_-]+\.md$/u;

const ID_RE = /^[\p{L}\p{N}_.-]+$/u;

/** Reads and changes the files of saved sessions. */
export class SessionFiles {
  constructor(private readonly dir: () => string) {}

  validId(id: string): boolean {
    return ID_RE.test(id) && !id.startsWith(".") && id !== "..";
  }

  async readRecord(id: string): Promise<SessionRecord | null> {
    try {
      return JSON.parse(await readFile(path.join(this.dir(), id, "transcript.json"), "utf8")) as SessionRecord;
    } catch {
      return null;
    }
  }

  async hasFile(id: string, name: string): Promise<boolean> {
    return stat(path.join(this.dir(), id, name)).then(
      (s) => s.isFile(),
      () => false,
    );
  }

  /** Changes a saved session's transcript.json, read again right before the write; null if there is none. */
  changeRecord(id: string, edit: (rec: SessionRecord) => void): Promise<SessionRecord | null> {
    const file = path.join(this.dir(), id, "transcript.json");
    return oneAtATime(file, async () => {
      const rec = await this.readRecord(id);
      if (!rec) return null;
      edit(rec);
      await writeFileAtomic(file, JSON.stringify(rec, null, 2));
      return rec;
    });
  }

  async readLinks(id: string): Promise<LinksReport | undefined> {
    try {
      return JSON.parse(await readFile(path.join(this.dir(), id, "links.json"), "utf8")) as LinksReport;
    } catch {
      return undefined;
    }
  }

  /**
   * Opens every link the participants cited in a saved session and records which ones open.
   * Runs only when the person asks: it makes requests from this machine.
   */
  async checkLinks(id: string, opts: { fetch?: typeof fetch } = {}): Promise<LinksReport | null> {
    if (!this.validId(id)) return null;
    const rec = await this.readRecord(id);
    if (!rec) return null;
    const sources = [
      ...rec.result.rounds.flatMap((r) => Object.values(r.positions).flatMap((p) => p.position?.sources ?? [])),
      ...rec.result.turns.flatMap((t) => t.position?.sources ?? []),
      ...(rec.result.dossiers ?? []).flatMap((d) => d.sources),
    ];
    const report = await checkLinks(extractUrls(sources), opts);
    await writeFileAtomic(path.join(this.dir(), id, "links.json"), JSON.stringify(report, null, 2));
    return report;
  }

  /** The dossiers of a saved session whose research/<name>.md exists; a deleted file drops its row. */
  async researchEntries(id: string, rec: SessionRecord): Promise<ResearchEntry[]> {
    const out: ResearchEntry[] = [];
    for (const d of rec.result.dossiers ?? []) {
      const name = d.file?.startsWith("research/") ? d.file.slice("research/".length) : null;
      if (!name || !RESEARCH_NAME.test(name) || !(await this.hasFile(id, d.file!))) continue;
      out.push({ seat: d.seat, name, durationMs: d.durationMs, sources: d.sources.length, summary: d.summary });
    }
    return out;
  }

  /** One dossier, read from its file; null if the session, the dossier or its file is gone. */
  async dossier(id: string, name: string): Promise<ResearchDossier | null> {
    if (!this.validId(id) || !RESEARCH_NAME.test(name)) return null;
    const rec = await this.readRecord(id);
    const d = rec?.result.dossiers?.find((x) => x.file === `research/${name}`);
    if (!rec || !d) return null;
    let text = await readFile(path.join(this.dir(), id, "research", name), "utf8").catch(() => null);
    if (text === null) return null;
    const { header, footer } = dossierParts(rec, d);
    if (text.startsWith(`${header}\n`)) text = text.slice(header.length + 1);
    if (footer && text.endsWith(footer)) text = text.slice(0, -footer.length);
    return {
      seat: d.seat,
      name,
      durationMs: d.durationMs,
      sources: d.sources.length,
      summary: d.summary,
      question: rec.question,
      markdown: withoutChartTables(text.trim()),
      sourceList: d.sources,
      research: researchOverview(rec, d.seat),
    };
  }

  /** report.md for export, with the questions asked after it as a section of their own. */
  async reportMarkdown(id: string): Promise<string | null> {
    if (!this.validId(id)) return null;
    const dir = path.join(this.dir(), id);
    const report = await readFile(path.join(dir, "report.md"), "utf8").catch(() => null);
    const items = report === null ? [] : await readFollowUps(dir);
    const rec = items.length ? await this.readRecord(id) : null;
    return report !== null && rec ? withFollowUps(report, items, rec.result) : report;
  }

  /** Writes limits.json: what the session used of each provider's subscription windows. */
  async saveLimits(id: string, result: ConsiliumResult, before: ProviderRateLimits[], limits: () => Promise<ProviderRateLimits[]>): Promise<void> {
    // Reading the limits starts the agents' CLIs; do not hold the finished session back for long.
    const read = await Promise.race([limits(), new Promise<null>((r) => setTimeout(() => r(null), 8_000).unref?.())]);
    if (!read) return;
    const started = Date.parse(result.startedAt);
    // A reading taken before the session started (Claude's limits come from an older consilium
    // until this one is saved) is not the end state: use what the agents reported in this session.
    const inSessionLast = latestRateLimits([result]);
    const after = [...new Set([...read, ...inSessionLast].map((l) => l.provider))].flatMap((provider) => {
      const current = read.find((l) => l.provider === provider);
      if (current && Date.parse(current.at) >= started) return [current];
      const last = inSessionLast.find((l) => l.provider === provider);
      return last ? [last] : [];
    });
    const inSession = earliestRateLimits(result);
    const baseline = [...new Set([...before, ...inSession].map((l) => l.provider))].flatMap((provider) => {
      const read = before.find((l) => l.provider === provider);
      const fresh = read && started - Date.parse(read.at) <= STALE_LIMITS_MS ? read : undefined;
      const fallback = inSession.find((l) => l.provider === provider);
      return fresh ? [fresh] : fallback ? [fallback] : [];
    });
    const providers = [...result.seats.map((x) => x.provider as string), result.moderator.provider];
    const spent = limitsSpent(baseline, after, providers, result.startedAt);
    await writeFileAtomic(path.join(this.dir(), id, "limits.json"), JSON.stringify({ before: baseline, after, spent }, null, 2));
  }

  async readLimits(id: string): Promise<LimitSpend[] | undefined> {
    try {
      const data = JSON.parse(await readFile(path.join(this.dir(), id, "limits.json"), "utf8")) as { spent?: LimitSpend[] };
      return data.spent?.length ? data.spent : undefined;
    } catch {
      return undefined;
    }
  }
}
