import { appendFile, mkdir, readFile } from "node:fs/promises";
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
  await appendFile(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
}

/** One question asked after the report: a single turn of one agent. */
export async function appendTurn(file: string, e: Omit<LedgerEntry, "turns" | "failedTurns"> & { ok: boolean }): Promise<void> {
  const { ok, ...rest } = e;
  await mkdir(path.dirname(file), { recursive: true });
  await appendFile(file, JSON.stringify({ ...rest, turns: 1, failedTurns: ok ? 0 : 1 } satisfies LedgerEntry) + "\n");
}

export async function summarizeLedger(file: string, month: string): Promise<{ provider: string; sessions: number; turns: number; failedTurns: number; minutes: number }[]> {
  const raw = await readFile(file, "utf8").catch(() => "");
  const byProvider = new Map<string, { sessions: Set<string>; turns: number; failedTurns: number; seconds: number }>();
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    const e = JSON.parse(line) as LedgerEntry;
    if (!e.at.startsWith(month)) continue;
    const a = byProvider.get(e.provider) ?? { sessions: new Set(), turns: 0, failedTurns: 0, seconds: 0 };
    a.sessions.add(e.session);
    a.turns += e.turns;
    a.failedTurns += e.failedTurns;
    a.seconds += e.seconds;
    byProvider.set(e.provider, a);
  }
  return [...byProvider].map(([provider, a]) => ({ provider, sessions: a.sessions.size, turns: a.turns, failedTurns: a.failedTurns, minutes: Math.round(a.seconds / 60) }));
}
