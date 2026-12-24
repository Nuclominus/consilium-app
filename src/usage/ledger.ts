import { appendFile, mkdir, open, readFile } from "node:fs/promises";
import path from "node:path";
import type { ConsiliumResult } from "../orchestrator/orchestrator.js";

export interface LedgerEntry {
  at: string;
  session: string;
  provider: string;
  seat: string;
  turns: number;
  failedTurns: number;
  seconds: number;
}

/**
 * Local usage log. Subscriptions do not expose remaining limits to the CLIs,
 * so we count turns and time per provider; the exact remaining quota is only
 * visible in each provider's account settings.
 */
export async function appendLedger(file: string, session: string, result: ConsiliumResult): Promise<void> {
  const providerOf = new Map(result.seats.map((s) => [s.id, s.provider as string]));
  providerOf.set("moderator", result.moderator.provider);
  const agg = new Map<string, LedgerEntry>();
  for (const t of result.turns) {
    const e = agg.get(t.seat) ?? { at: result.finishedAt, session, provider: providerOf.get(t.seat) ?? "?", seat: t.seat, turns: 0, failedTurns: 0, seconds: 0 };
    e.turns++;
    if (!t.ok) e.failedTurns++;
    e.seconds += Math.round(t.durationMs / 1000);
    agg.set(t.seat, e);
  }
  await appendEntries(file, [...agg.values()]);
}

export async function appendEntries(file: string, entries: LedgerEntry[]): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await appendFile(file, `${(await endsMidLine(file)) ? "\n" : ""}${entries.map((e) => JSON.stringify(e)).join("\n")}\n`);
}

/** A crash or a full disk can cut the last line; an entry added right after it would be lost with it. */
async function endsMidLine(file: string): Promise<boolean> {
  const f = await open(file, "r").catch(() => null);
  if (!f) return false;
  try {
    const { size } = await f.stat();
    return size > 0 && (await f.read(Buffer.alloc(1), 0, 1, size - 1)).buffer.toString() !== "\n";
  } finally {
    await f.close();
  }
}

/** One line of the ledger; null when it is damaged. */
function parseEntry(line: string): LedgerEntry | null {
  try {
    const e = JSON.parse(line) as LedgerEntry | null;
    return e && typeof e.at === "string" && typeof e.provider === "string" && [e.turns, e.failedTurns, e.seconds].every(Number.isFinite) ? e : null;
  } catch {
    return null;
  }
}

/** One question asked after the report: a single turn of one agent. */
export async function appendTurn(file: string, e: Omit<LedgerEntry, "turns" | "failedTurns"> & { ok: boolean }): Promise<void> {
  const { ok, ...rest } = e;
  await appendEntries(file, [{ ...rest, turns: 1, failedTurns: ok ? 0 : 1 }]);
}

export async function summarizeLedger(file: string, month: string): Promise<{ provider: string; sessions: number; turns: number; failedTurns: number; minutes: number }[]> {
  const raw = await readFile(file, "utf8").catch(() => "");
  const byProvider = new Map<string, { sessions: Set<string>; turns: number; failedTurns: number; seconds: number }>();
  for (const line of raw.split("\n")) {
    const e = parseEntry(line);
    if (!e?.at.startsWith(month)) continue;
    const a = byProvider.get(e.provider) ?? { sessions: new Set(), turns: 0, failedTurns: 0, seconds: 0 };
    a.sessions.add(e.session);
    a.turns += e.turns;
    a.failedTurns += e.failedTurns;
    a.seconds += e.seconds;
    byProvider.set(e.provider, a);
  }
  return [...byProvider].map(([provider, a]) => ({ provider, sessions: a.sessions.size, turns: a.turns, failedTurns: a.failedTurns, minutes: Math.round(a.seconds / 60) }));
}
