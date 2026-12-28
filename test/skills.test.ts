import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ApiAgent } from "../src/agents/api-agent.js";
import { HeadlessAgent } from "../src/agents/headless-agent.js";
import { PROVIDERS } from "../src/agents/providers.js";
import { BUILTIN_DIR, listPresets, loadRole, loadSkills } from "../src/config/load.js";
import { PanelSchema, RoleSchema, type Role } from "../src/config/schema.js";
import { runConsilium } from "../src/orchestrator/orchestrator.js";
import { critiquePrompt, openingPrompt, researchPrompt } from "../src/prompts/builder.js";
import { skillsFor, type SkillSet } from "../src/prompts/skills.js";
import { fakeFactory, position } from "./fakes/fake-agent.js";

const noUser = { builtin: BUILTIN_DIR, user: "/nonexistent" };
const set = await loadSkills(noUser);
const roleIds = await listPresets("roles", noUser);
const role = (id: string) => loadRole(id, noUser);
const roles = new Map(await Promise.all(roleIds.map(async (id) => [id, await role(id)] as const)));
const ids = async (id: string, extra: Partial<Parameters<typeof skillsFor>[1]> = {}) => skillsFor(set, { phase: "opening", provider: "gemini", role: await role(id), depth: "standard", ...extra }).map((s) => s.id);

describe("built-in skills", () => {
  it("gives Gemini the evidence search and some roles one method of their own", async () => {
    expect(await ids("researcher")).toEqual(["evidence-search"]);
    expect(await ids("skeptic")).toEqual(["evidence-search", "failure-analysis"]);
    expect(await ids("risk-analyst")).toEqual(["evidence-search", "failure-analysis"]);
    expect(await ids("analyst")).toEqual(["evidence-search"]);
  });

  it("gives Claude and GPT nothing, in any role and at any depth", async () => {
    for (const provider of ["claude", "gpt"] as const)
      for (const id of roleIds) for (const depth of ["fast", "standard", "deep", "unlimited"] as const) expect(await ids(id, { provider, depth })).toEqual([]);
  });

  it("never gives a participant more than two", async () => {
    for (const id of roleIds) expect((await ids(id)).length).toBeLessThanOrEqual(2);
    const crowded: SkillSet = { ...set, skills: [...set.skills, { ...set.skills[0]!, id: "third" }, { ...set.skills[0]!, id: "fourth" }] };
    expect(skillsFor(crowded, { phase: "opening", provider: "gemini", role: await role("skeptic"), depth: "standard" })).toHaveLength(2);
  });

  it("adds nothing in critique", async () => {
    for (const id of roleIds) expect(await ids(id, { phase: "critique" })).toEqual([]);
  });

  it("uses the short text at fast depth and the full one at every other depth", async () => {
    const text = async (depth: "fast" | "standard" | "deep" | "unlimited") => skillsFor(set, { phase: "opening", provider: "gemini", role: await role("skeptic"), depth }).map((s) => s.text);
    const short = await text("fast");
    const full = await text("standard");
    expect(await text("deep")).toEqual(full);
    expect(await text("unlimited")).toEqual(full);
    short.forEach((s, i) => expect(s.length).toBeLessThan(full[i]!.length));
    expect(short[0]).toContain("two searches");
  });

  it("does not repeat the search method to a participant with a Deep Research dossier", async () => {
    expect(await ids("skeptic", { researched: true })).toEqual(["failure-analysis"]);
    expect(await ids("researcher", { researched: true })).toEqual([]);
  });

  it("gives a person's own or edited role no method made for a built-in role", async () => {
    const own: Role = { id: "lawyer", title: "Lawyer", prompt: "Assess the contract." };
    expect(skillsFor(set, { phase: "opening", provider: "gemini", role: own, depth: "standard" }).map((s) => s.id)).toEqual(["evidence-search"]);
    const edited = { ...(await role("skeptic")), prompt: "My own text." };
    expect(skillsFor(set, { phase: "opening", provider: "gemini", role: edited, depth: "standard" }).map((s) => s.id)).toEqual(["evidence-search"]);
    expect(skillsFor(set, { phase: "opening", provider: "claude", role: edited, depth: "standard" })).toEqual([]);
    const looks = { ...(await role("skeptic")), title: "Doubter", icon: "eye" };
    expect(skillsFor(set, { phase: "opening", provider: "gemini", role: looks, depth: "standard" })).toHaveLength(2);
  });

  it("reads only the bundled files, also when the person overrides a role", async () => {
    const user = await mkdtemp(path.join(os.tmpdir(), "consilium-skills-"));
    for (const kind of ["roles", "skills"]) await mkdir(path.join(user, kind));
    await writeFile(path.join(user, "roles", "skeptic.yaml"), "id: skeptic\ntitle: Mine\nprompt: My own text.\n");
    await writeFile(path.join(user, "skills", "x.yaml"), "id: x\n");
    const dirs = { builtin: BUILTIN_DIR, user };
    const loaded = await loadSkills(dirs);
    expect(loaded.skills.map((s) => s.id)).toEqual(set.skills.map((s) => s.id));
    const mine = await loadRole("skeptic", dirs);
    expect(mine.prompt).toBe("My own text.");
    expect(skillsFor(loaded, { phase: "opening", provider: "gemini", role: mine, depth: "standard" }).map((s) => s.id)).toEqual(["evidence-search"]);
  });

  it("names only roles that exist", () => {
    for (const s of set.skills) for (const r of s.roles ?? []) expect(roleIds).toContain(r);
  });
});

describe("skills in the prompts", () => {
  const base = { question: "Q?", role: RoleSchema.parse({ id: "x", title: "X", prompt: "Do." }), seat: { label: "A", roleTitle: "X" }, materials: [], language: "auto" };

  it("puts the skills before the answer format, and leaves no trace without them", () => {
    const p = openingPrompt({ ...base, skills: [{ id: "a", text: "# Method A" }, { id: "b", text: "# Method B" }] });
    expect(p.indexOf("Q?")).toBeLessThan(p.indexOf("# Method A"));
    expect(p.indexOf("# Method A")).toBeLessThan(p.indexOf("# Method B"));
    expect(p.indexOf("# Method B")).toBeLessThan(p.indexOf("End your answer with one fenced JSON block"));
    expect(openingPrompt(base)).not.toContain("How to work");
  });

  it("puts a limit set by the person above the rules and the methods", () => {
    for (const p of [openingPrompt(base), researchPrompt(base)]) expect(p).toContain("limits the sources or the scope");
    expect(critiquePrompt({ round: 1, peers: [], language: "auto" })).not.toContain("How to work");
  });
});

describe("skills in a consilium", () => {
  const run = async (panel: Record<string, unknown>) => {
    const f = fakeFactory();
    await runConsilium({ question: "Q", panel: PanelSchema.parse({ name: "P", rounds: { critique: 1 }, moderator: { provider: "claude" }, ...panel }), roles, materials: [], workdir: os.tmpdir(), createAgent: f.factory, retryDelaysMs: [] });
    return f;
  };
  const block = (prompt: string) => prompt.slice(prompt.indexOf("How to work"), prompt.indexOf("Give your independent position"));

  it("gives the methods only to Gemini, the same over every transport, in the first round only", async () => {
    const seats = (["claude", "gemini", "gpt"] as const).flatMap((provider) => (["acp", "headless"] as const).map((transport) => ({ id: `${provider}-${transport}`, provider, transport, role: "skeptic" })));
    const f = await run({ participants: seats });
    const prompts = seats.map((s) => f.agents.get(s.id)!.prompts);
    for (const method of ["How to work", "# Evidence search", "# Failure analysis"]) expect(prompts.map((p) => p[0]!.includes(method))).toEqual([false, false, true, true, false, false]);
    expect(block(prompts[2]![0]!)).toBe(block(prompts[3]![0]!));
    for (const p of prompts) expect(p[0]).toContain("limits the sources or the scope");
    for (const p of prompts) expect(p[1]).not.toContain("How to work");
    expect(f.requests.every((r) => !r.instructions?.includes("Failure analysis"))).toBe(true);
  });

  it("reaches API and command-line agents unchanged", async () => {
    const seen = new Map<string, string[]>();
    const see = (name: string, prompt: string) => (seen.set(name, [...(seen.get(name) ?? []), prompt]), position(name));
    const f = fakeFactory();
    await runConsilium({
      question: "Q", roles, materials: [], workdir: os.tmpdir(), retryDelaysMs: [],
      panel: PanelSchema.parse({ name: "P", rounds: { critique: 0 }, moderator: { provider: "claude" }, participants: [{ id: "api", provider: "gemini", role: "skeptic" }, { id: "cli", provider: "gemini", transport: "headless", role: "skeptic" }] }),
      createAgent: async (req) => {
        if (req.name === "api") return new ApiAgent("api", { model: "m", historyLength: 0, rollback: () => {}, turn: async (prompt) => ({ text: see("api", prompt), usage: { inputTokens: 1, outputTokens: 1 } }) }, req.workdir);
        if (req.name === "cli") return new HeadlessAgent("cli", { ...PROVIDERS.gemini, headless: async (prompt) => ({ ok: true, text: see("cli", prompt), run: { ok: true, exitCode: 0, notFound: false, stdout: "", stderr: "", timedOut: false, durationMs: 1 } }) }, req.workdir);
        return f.factory(req);
      },
    });
    expect(block(seen.get("api")![0]!)).toContain("Failure analysis");
    expect(block(seen.get("api")![0]!)).toContain("# Evidence search");
    expect(block(seen.get("cli")![0]!)).toBe(block(seen.get("api")![0]!));
  });

  it("follows the panel's depth", async () => {
    const f = await run({ depth: "fast", participants: [{ id: "a", provider: "gemini", role: "skeptic" }, { id: "b", provider: "gemini", role: "engineer" }] });
    const short = (id: string) => set.skills.find((s) => s.id === id)!.short;
    expect(f.agents.get("a")!.prompts[0]).toContain(`${short("evidence-search")}\n\n${short("failure-analysis")}`);
    expect(f.agents.get("b")!.prompts[0]).toContain(short("evidence-search"));
    expect(f.agents.get("b")!.prompts[0]).not.toContain("Failure analysis");
  });

  it("asks for the exact page as a source and limits the search", async () => {
    const { text, short } = set.skills.find((s) => s.id === "evidence-search")!;
    for (const t of [text, short]) {
      expect(t).toMatch(/exact page/);
      expect(t).toMatch(/home page/);
      expect(t).toMatch(/redirect address/);
      expect(t).toContain('"(unverified)"');
      expect(t).toMatch(/no source/);
    }
    expect(text).toMatch(/about ten searches and opened pages in total/);
    expect(text).toMatch(/Unless this turn says Deep mode/);
    expect(short).not.toMatch(/about ten/);
  });
});
