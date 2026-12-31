import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ProviderId } from "../agents/providers.js";
import { askableSeats } from "../orchestrator/followup.js";
import { matcher } from "../session/match.js";
import { seatColors } from "../session/seat-colors.js";
import { type PassageKind, type ReportText, reportText } from "../session/passages.js";
import type { SessionRecord } from "../session/store.js";
import { identity } from "./session-index.js";
import type { SessionSummary } from "./session-types.js";

export interface SearchSeat {
  id: string;
  /** 0 to 7. */
  color: number;
  icon?: string;
  role?: string;
  provider: ProviderId;
  title: string;
}

export interface SearchHit {
  /** "question": in the question or the title, not in the report. */
  kind: PassageKind | "question";
  text: string;
  seat?: SearchSeat;
}

export interface FoundSession {
  session: SessionSummary;
  /** The short answer of its report. */
  answer?: string;
  /** Who can be asked about the report: seat ids and "moderator". */
  askable: string[];
  hits: SearchHit[];
}

export interface SearchResult {
  /** The newest of the sessions with matches. */
  sessions: FoundSession[];
  /** How many sessions have matches. */
  total: number;
}

/** A common word is in every report: the page shows the newest ones and says how many there are. */
export const MAX_SESSIONS = 100;
/** A passage is cut around the match, so a long one still shows it. */
const MAX_TEXT = 420;
const BEFORE_MATCH = 120;
/** Transcripts reach megabytes each: only a few are in memory at once. */
const READS_AT_ONCE = 8;

interface Doc extends ReportText {
  seats: SearchSeat[];
  askable: string[];
}

/**
 * The text of the saved reports, kept in memory: the first search reads every transcript, the next
 * ones only those that changed.
 */
export class SessionSearch {
  private dir?: string;
  private docs = new Map<string, { file: string; doc: Doc | null }>();
  /** Searches wait for each other, so typing does not read the same transcripts twice. */
  private queue: Promise<unknown> = Promise.resolve();

  async search(dir: string, sessions: SessionSummary[], query: string, visible: (s: SessionSummary) => boolean = () => true): Promise<SearchResult> {
    const m = matcher(query);
    if (!m) return { sessions: [], total: 0 };
    const reading = this.queue.then(() => this.refresh(dir, sessions.filter((s) => s.hasReport).map((s) => s.id)));
    this.queue = reading.catch(() => {});
    const docs = await reading;
    const found: FoundSession[] = [];
    let total = 0;
    // Filtered here and not before: the texts of the others stay in memory for the next search.
    for (const session of sessions.filter(visible)) {
      const doc = docs.get(session.id)?.doc;
      const asked = [session.question, session.title ?? ""].find(m.matches);
      const passages = (doc?.passages ?? []).filter((p) => m.matches(p.text));
      if (!passages.length && !asked) continue;
      total++;
      if (found.length >= MAX_SESSIONS) continue;
      const cut = (text: string) => around(text, m.ranges(text)[0]?.[0] ?? 0);
      found.push({
        session,
        ...(doc?.answer ? { answer: around(doc.answer, 0) } : {}),
        askable: doc?.askable ?? [],
        hits: [
          ...passages.map((p): SearchHit => ({ kind: p.kind, text: cut(p.text), ...(p.seat !== undefined ? { seat: doc!.seats[p.seat]! } : {}) })),
          ...(asked ? [{ kind: "question" as const, text: cut(asked) }] : []),
        ],
      });
    }
    return { sessions: found, total };
  }

  private async refresh(dir: string, ids: string[]): Promise<Map<string, { file: string; doc: Doc | null }>> {
    if (this.dir !== dir) {
      this.dir = dir;
      this.docs = new Map();
    }
    const docs = this.docs;
    const present = new Set(ids);
    for (const id of docs.keys()) if (!present.has(id)) docs.delete(id);
    const left = [...ids];
    const reader = async () => {
      for (let id = left.pop(); id !== undefined; id = left.pop()) {
        const transcript = path.join(dir, id, "transcript.json");
        const file = await identity(transcript);
        if (file === null) docs.delete(id);
        else if (docs.get(id)?.file !== file) docs.set(id, { file, doc: await readDoc(transcript) });
      }
    };
    await Promise.all(Array.from({ length: READS_AT_ONCE }, reader));
    return docs;
  }
}

async function readDoc(transcript: string): Promise<Doc | null> {
  try {
    const rec = JSON.parse(await readFile(transcript, "utf8")) as SessionRecord;
    const text = reportText(rec);
    const colors = seatColors(rec.result.seats);
    return text && { ...text, seats: rec.result.seats.map((s, i) => ({ id: s.id, color: colors[i]!, ...(s.role.icon ? { icon: s.role.icon } : {}), role: s.role.id, provider: s.provider, title: s.role.title })), askable: askableSeats(rec.result) };
  } catch {
    // One damaged transcript must not break the search in the others.
    return null;
  }
}

/** The part of a long text around `at`, cut between words. */
function around(text: string, at: number): string {
  if (text.length <= MAX_TEXT) return text;
  let from = Math.max(0, Math.min(at - BEFORE_MATCH, text.length - MAX_TEXT));
  if (from > 0) {
    const space = text.indexOf(" ", from);
    from = space >= 0 && space < at ? space + 1 : from;
  }
  let to = Math.min(text.length, from + MAX_TEXT);
  if (to < text.length) {
    const space = text.lastIndexOf(" ", to);
    to = space > at + BEFORE_MATCH ? space : to;
  }
  return `${from > 0 ? "…" : ""}${text.slice(from, to).trim()}${to < text.length ? "…" : ""}`;
}
