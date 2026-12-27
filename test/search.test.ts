import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_SESSIONS } from "../src/server/search.js";
import { createConsiliumServer } from "../src/server/server.js";
import { SessionManager } from "../src/server/sessions.js";
import { reportText } from "../src/session/passages.js";
import { saveSession, type SessionRecord } from "../src/session/store.js";
import { fakeFactory } from "./fakes/fake-agent.js";

const REPORT = `## Коротка відповідь
Так, але через **пілот** на три місяці.

## Позиції учасників
**Аналітик (A).** Вимірювати продуктивність варто за результатами.
- і не годинами

**Скептик (B), впевненість 0.6.** Ефект новизни мине.

## Згоди
- Продуктивність не падає, якщо [скоротити зустрічі](https://x.test).

## Розбіжності
### Чи вистачить даних
Скептик вважає, що даних мало.

| Критерій | A | B |
| --- | --- | --- |
| Дані | досить | мало |

## Джерела
- Список модератора

## Що лишається відкритим
1. Хто міряє результат? [A, B]
`;

const seat = (id: string, label: string, provider: string, title: string) => ({ id, label, provider, role: { id, title }, transport: "acp" });

const record = (more: { question?: string; report?: string | null; title?: string; sources?: string[]; startedAt?: string; rec?: Partial<SessionRecord> } = {}): SessionRecord =>
  ({
    question: more.question ?? "Чи переходити на чотири дні?",
    panel: { name: "p", scenario: "standard", participants: [] },
    materials: [],
    result: {
      seats: [seat("a", "A", "claude", "Аналітик"), seat("b", "B", "gemini", "Скептик")],
      moderator: { provider: "claude", usedFallback: false },
      rounds: more.sources ? [{ round: 0, positions: { a: { position: { sources: more.sources } } } }] : [],
      turns: [],
      dropped: [],
      stoppedEarly: null,
      userNotes: [],
      ...(more.title ? { title: more.title } : {}),
      report: more.report === undefined ? REPORT : more.report,
      startedAt: more.startedAt ?? "2026-12-01T10:00:00.000Z",
      finishedAt: "2026-12-01T10:05:00.000Z",
    },
    ...more.rec,
  }) as unknown as SessionRecord;

const tmp = () => mkdtemp(path.join(os.tmpdir(), "consilium-search-"));
const manager = (sessionsDir: string) => new SessionManager({ sessionsDir, createAgent: fakeFactory().factory, ledger: null });

async function save(root: string, id: string, rec = record()): Promise<string> {
  const dir = path.join(root, id);
  await mkdir(dir, { recursive: true });
  await saveSession(dir, rec, "# R");
  return dir;
}

describe("report passages", () => {
  it("sorts every piece of the report by what it is", () => {
    const text = reportText(record())!;
    expect(text.answer).toBe("Так, але через пілот на три місяці.");
    expect(text.passages).toEqual([
      { kind: "conclusion", text: "Так, але через пілот на три місяці." },
      { kind: "position", text: "Вимірювати продуктивність варто за результатами.", seat: 0 },
      { kind: "position", text: "і не годинами", seat: 0 },
      { kind: "position", text: "Ефект новизни мине.", seat: 1 },
      { kind: "conclusion", text: "Продуктивність не падає, якщо скоротити зустрічі." },
      { kind: "dispute", text: "Чи вистачить даних" },
      { kind: "dispute", text: "Скептик вважає, що даних мало." },
      { kind: "dispute", text: "Критерій · A · B" },
      { kind: "dispute", text: "Дані · досить · мало" },
      { kind: "conclusion", text: "Хто міряє результат?" },
      { kind: "source", text: "Список модератора" },
    ]);
  });

  it("takes the sources the page shows: the materials and what the participants cited", () => {
    const rec = record({ sources: ["https://a.test", "materials/plan.md, p. 2", "https://a.test"], rec: { materials: [{ path: "materials/plan.md", source: "plan.md" }] as unknown as SessionRecord["materials"] } });
    expect(reportText(rec)!.passages.filter((p) => p.kind === "source").map((p) => p.text)).toEqual(["plan.md", "https://a.test"]);
  });

  it("finds the short answer after the opening section of a branch", () => {
    const text = reportText(record({ report: `## Чим відрізняється\nНічим.\n\n${REPORT}` }))!;
    expect(text.answer).toBe("Так, але через пілот на три місяці.");
    expect(text.passages[0]).toEqual({ kind: "conclusion", text: "Нічим." });
  });

  it("keeps a report without sections, and leaves out charts", () => {
    expect(reportText(record({ report: "Просто текст.\n\n```chart\n{\"type\":\"bar\"}\n```\n\nКінець." }))!.passages.map((p) => p.text)).toEqual(["Просто текст.", "Кінець."]);
    expect(reportText(record({ report: null }))).toBeNull();
  });
});

describe("search in sessions", () => {
  it("returns the matches of each session, newest first", async () => {
    const root = await tmp();
    await save(root, "old");
    await save(root, "new", record({ startedAt: "2026-12-05T10:00:00.000Z", question: "Як міряти продуктивність?" }));
    await save(root, "other", record({ report: "## Short answer\nNothing here." }));
    const r = await manager(root).search("продуктивність");
    expect(r.total).toBe(2);
    expect(r.sessions.map((s) => [s.session.id, s.hits.map((h) => h.kind)])).toEqual([
      ["new", ["position", "conclusion", "question"]],
      ["old", ["position", "conclusion"]],
    ]);
    expect(r.sessions[1]!.hits[0]!.seat).toEqual({ id: "a", color: 0, role: "a", provider: "claude", title: "Аналітик" });
    expect(r.sessions[1]!.answer).toBe("Так, але через пілот на три місяці.");
  });

  it("finds a session without a report by its question or title", async () => {
    const root = await tmp();
    await save(root, "failed", record({ report: null, question: "Чи варто переїхати?" }));
    await save(root, "titled", record({ report: null, question: "q?", title: "Великий переїзд" }));
    const hits = async (q: string) => (await manager(root).search(q)).sessions.map((s) => [s.session.id, s.hits]);
    expect(await hits("переїхати")).toEqual([["failed", [{ kind: "question", text: "Чи варто переїхати?" }]]]);
    expect(await hits("великий")).toEqual([["titled", [{ kind: "question", text: "Великий переїзд" }]]]);
  });

  it("sees changed and deleted sessions, and survives a damaged one", async () => {
    const root = await tmp();
    await save(root, "one");
    await save(root, "two");
    const m = manager(root);
    const ids = async (q: string) => (await m.search(q)).sessions.map((s) => s.session.id).sort();
    expect(await ids("новизни")).toEqual(["one", "two"]);
    await save(root, "one", record({ report: "## Коротка відповідь\nІнше." }));
    expect(await ids("новизни")).toEqual(["two"]);
    expect(await ids("інше")).toEqual(["one"]);
    await rm(path.join(root, "two"), { recursive: true });
    await writeFile(path.join(root, "one", "transcript.json"), (await readFile(path.join(root, "one", "transcript.json"), "utf8")).slice(0, 40));
    expect(await ids("новизни")).toEqual([]);
  });

  it("cuts a long passage around the match", async () => {
    const root = await tmp();
    await save(root, "long", record({ report: `## Коротка відповідь\n${"слово ".repeat(300)}знахідка ${"кінець ".repeat(300)}` }));
    const text = (await manager(root).search("знахідка")).sessions[0]!.hits[0]!.text;
    expect(text.length).toBeLessThan(430);
    expect(text).toMatch(/^…слово .*знахідка .*кінець…$/);
  });

  it("shows the newest sessions and counts the rest; leaves evaluation runs out", async () => {
    const root = await tmp();
    for (let i = 0; i < MAX_SESSIONS + 3; i++) await save(root, `s${i}`, record({ startedAt: new Date(Date.UTC(2026, 0, 1 + i)).toISOString() }));
    await save(root, "eval", record({ rec: { evalRun: "e" } }));
    const r = await manager(root).search("новизни");
    expect([r.total, r.sessions.length, r.sessions[0]!.session.id]).toEqual([MAX_SESSIONS + 3, MAX_SESSIONS, `s${MAX_SESSIONS + 2}`]);
  });
});

describe("GET /api/search", () => {
  it("answers with the matches, and with nothing for a short or missing query", async () => {
    const root = await tmp();
    await save(root, "one");
    const { server } = createConsiliumServer({ sessionsDir: root, createAgent: fakeFactory().factory, ledger: null });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const get = async (q: string) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/search${q}`)).json() as Promise<{ total: number; sessions: unknown[] }>;
      expect((await get(`?q=${encodeURIComponent("новизни")}`)).total).toBe(1);
      expect(await get("?q=a")).toEqual({ sessions: [], total: 0 });
      expect(await get("")).toEqual({ sessions: [], total: 0 });
    } finally {
      server.close();
    }
  });
});
