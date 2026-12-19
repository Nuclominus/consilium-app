import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PanelSchema, type Role } from "../src/config/schema.js";
import { runConsilium } from "../src/orchestrator/orchestrator.js";
import { eventsFromResult } from "../src/server/sessions.js";
import { renderReport } from "../src/session/report.js";
import { appendLedger, summarizeLedger } from "../src/usage/ledger.js";
import { fakeFactory } from "./fakes/fake-agent.js";

const roles = new Map<string, Role>([
  ["analyst", { id: "analyst", title: "Аналітик", prompt: "x" }],
  ["skeptic", { id: "skeptic", title: "Скептик", prompt: "x" }],
]);
const panel = PanelSchema.parse({
  name: "Тест",
  rounds: { critique: 1, early_stop: false },
  moderator: { provider: "claude" },
  participants: [
    { id: "a", provider: "claude", model: "sonnet", role: "analyst" },
    { id: "b", provider: "gemini", role: "skeptic" },
  ],
});

describe("report and ledger", () => {
  it("renders metadata, the moderator report and final positions", async () => {
    const f = fakeFactory({ b: () => ({ error: { kind: "auth", message: "expired" } }) });
    const p2 = PanelSchema.parse({ ...panel, participants: [...panel.participants, { id: "c", provider: "gemini", role: "skeptic" }] });
    const result = await runConsilium({ question: "Питання?", panel: p2, roles, materials: [], workdir: "/tmp", createAgent: f.factory, retryDelaysMs: [0] });
    const md = renderReport({ question: "Питання?", panel: p2, materials: [], result });
    expect(md).toContain("# Консиліум: Short title");
    expect(md).toContain("> Питання?");
    expect(md).toContain("| A | Аналітик | Claude (sonnet) | acp |");
    expect(md).toContain("вибув: auth: expired");
    expect(md).toContain("Report by moderator");
    expect(md).toContain("### Учасник C (Скептик)");
    expect(md).not.toContain('"thesis"');
  });

  it("names the models that answered, also for sessions saved before they were recorded", async () => {
    const result = await runConsilium({ question: "Q?", panel, roles, materials: [], workdir: "/tmp", createAgent: fakeFactory().factory });
    result.seats[0]!.usedModel = "claude-sonnet-5-5";
    result.seats[1]!.usedModel = "gemini-4-neon";
    result.moderator.usedModel = "claude-opus-5-5";
    const md = renderReport({ question: "Q?", panel, materials: [], result });
    expect(md).toContain("Claude (claude-sonnet-5-5)");
    expect(md).toContain("Gemini (gemini-4-neon)");
    expect(md).toContain("- Модератор: Claude (claude-opus-5-5)");

    delete result.moderator.usedModel;
    result.turns.filter((t) => t.seat === "moderator").at(-1)!.events.push({ type: "other", update: "usage_update", data: { _meta: { "_claude/model": "claude-opus-5" } } });
    const start = eventsFromResult(result)[0]!.event;
    expect(start.type === "starting" && start.moderator.usedModel).toBe("claude-opus-5");
  });

  it("falls back to positions when there is no synthesis", async () => {
    const f = fakeFactory({ moderator: () => ({ error: { kind: "auth", message: "expired" } }) });
    const result = await runConsilium({ question: "Q", panel, roles, materials: [], workdir: "/tmp", createAgent: f.factory });
    expect(result.report).toBeNull();
    expect(renderReport({ question: "Q", panel, materials: [], result })).toContain("## Підсумку немає");
  });

  it("aggregates usage per provider", async () => {
    const f = fakeFactory();
    const result = await runConsilium({ question: "Q", panel, roles, materials: [], workdir: "/tmp", createAgent: f.factory });
    const file = path.join(await mkdtemp(path.join(os.tmpdir(), "consilium-ledger-")), "ledger.jsonl");
    await appendLedger(file, "s1", result);
    await appendLedger(file, "s2", result);
    expect((await readFile(file, "utf8")).trim().split("\n")).toHaveLength(6);
    const rows = await summarizeLedger(file, result.finishedAt.slice(0, 7));
    const claude = rows.find((r) => r.provider === "claude")!;
    expect(claude.sessions).toBe(2);
    expect(claude.turns).toBe(2 * (2 + 2)); // seat a: 2 turns, moderator: title + synthesis
  });
});
