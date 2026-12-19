import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_DIR, ConfigError, listPresets, loadPanel, loadScenario } from "../src/config/load.js";
import { runConsilium } from "../src/orchestrator/orchestrator.js";
import { renderReport } from "../src/session/report.js";
import { fakeFactory } from "./fakes/fake-agent.js";

const dirs = { builtin: BUILTIN_DIR, user: "/nonexistent" };
const base = { question: "Чи варто X?", materials: [], workdir: "/tmp", retryDelaysMs: [0] };

describe("scenarios", () => {
  it("every built-in panel loads with its scenario", async () => {
    for (const name of await listPresets("panels", dirs)) {
      const { panel, scenario } = await loadPanel(name, dirs);
      expect(scenario.id).toBe(panel.scenario);
    }
    expect(await listPresets("scenarios", dirs)).toEqual(["debate", "devils-advocate", "expert-panel", "standard"]);
  });

  it("rejects a debate panel without both sides", async () => {
    await expect(loadPanel("expert", dirs, "debate")).rejects.toThrow(/needs participants with stance: pro, con/);
  });

  it("rejects a stance the scenario does not know", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "consilium-sc-"));
    const file = path.join(dir, "p.yaml");
    await writeFile(file, "name: p\nscenario: debate\nmoderator: { provider: claude }\nparticipants:\n  - { id: a, provider: claude, role: advocate, stance: pro }\n  - { id: b, provider: gemini, role: advocate, stance: con }\n  - { id: c, provider: gemini, role: advocate, stance: neutral }\n");
    await expect(loadPanel(file, dirs)).rejects.toThrow(ConfigError);
    await expect(loadPanel(file, dirs)).rejects.toThrow(/stance 'neutral'/);
  });

  it("debate: sides get their instructions, see the opponent's side, judge writes a verdict", async () => {
    const { panel, roles, scenario } = await loadPanel("debate", dirs);
    const f = fakeFactory();
    const r = await runConsilium({ ...base, panel, roles, scenario, createAgent: f.factory });
    const pro = f.agents.get("pro")!.prompts;
    const con = f.agents.get("con")!.prompts;
    expect(pro[0]).toContain("Your assigned stance: за.");
    expect(pro[0]).toContain("You argue FOR the proposition");
    expect(con[0]).toContain("You argue AGAINST the proposition");
    expect(pro[1]).toContain("Participant B (role: Промовець, side: проти)");
    expect(pro[1]).toContain("Remember your assigned stance: за.");
    expect(pro[1]).toContain("Rebut the other side's strongest points");
    const moderatorPrompts = f.agents.get("moderator")!.prompts;
    expect(moderatorPrompts.at(-1)).toContain("You are the judge of this debate");
    expect(moderatorPrompts.at(-1)).toContain("Participant A (role: Промовець, stance: за)");
    const md = renderReport({ question: base.question, panel, materials: [], result: r, scenario });
    expect(md).toContain("- Сценарій: Дебати за і проти");
    expect(md).toContain("| A | Промовець (за) |");
  });

  it("devil's advocate: the stance stays hidden from peers but not from the moderator", async () => {
    const { panel, roles, scenario } = await loadPanel("devils-advocate", dirs);
    const f = fakeFactory();
    await runConsilium({ ...base, panel: { ...panel, rounds: { critique: 1, early_stop: false } }, roles, scenario, createAgent: f.factory });
    expect(f.agents.get("devil")!.prompts[0]).toContain("You are the devil's advocate");
    expect(f.agents.get("analyst")!.prompts[0]).not.toContain("You are the devil's advocate");
    // GPT (Codex) reads files only through its sandboxed shell, Claude must not run commands.
    expect(f.agents.get("pragmatist")!.prompts[0]).toContain("use read-only shell commands");
    expect(f.agents.get("analyst")!.prompts[0]).toContain("do not run commands");
    const analystCritique = f.agents.get("analyst")!.prompts[1]!;
    expect(analystCritique).toContain("Participant C (role: Скептик)");
    expect(analystCritique).not.toContain("адвокат диявола");
    expect(f.agents.get("moderator")!.prompts.at(-1)).toContain("stance: адвокат диявола");
  });

  it("expert panel keeps the common report sections and adds its guidance", async () => {
    const { panel, roles, scenario } = await loadPanel("expert-panel", dirs);
    const f = fakeFactory();
    await runConsilium({ ...base, panel, roles, scenario, createAgent: f.factory });
    expect(f.agents.get("economist")!.prompts[0]).toContain("strictly from your area of expertise");
    const prompt = f.agents.get("moderator")!.prompts.at(-1)!;
    expect(prompt).toContain("exactly these six sections");
    expect(prompt).toContain("Positions of the participants");
    expect(prompt).toContain("questions no expert on the panel could answer");
  });

  it("a scenario can force early stop off", async () => {
    const { panel, roles } = await loadPanel("expert", dirs);
    const scenario = { ...(await loadScenario("standard", dirs)), early_stop: false };
    const f = fakeFactory({ moderator: (p) => (p.includes('"continue"') ? '```json\n{"continue": false, "reason": "x"}\n```' : "Report") });
    const r = await runConsilium({ ...base, panel, roles, scenario, createAgent: f.factory });
    expect(r.stoppedEarly).toBeNull();
    expect(r.rounds).toHaveLength(3);
  });
});
