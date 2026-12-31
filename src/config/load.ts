import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml, stringify as stringifyYaml, YAMLParseError } from "yaml";
import { z } from "zod";
import type { SkillSet } from "../prompts/skills.js";
import { EvalSetSchema, PanelSchema, RoleSchema, ScenarioSchema, SkillSchema, type EvalSet, type Panel, type Role, type Scenario } from "./schema.js";

/** Built-in presets shipped with the repo. */
export const BUILTIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../presets");
/** User presets override built-in ones with the same name. */
export const USER_DIR = process.env.CONSILIUM_CONFIG_DIR ?? path.join(os.homedir(), ".config", "consilium");

export interface ConfigDirs {
  builtin: string;
  user: string;
}

const defaultDirs: ConfigDirs = { builtin: BUILTIN_DIR, user: USER_DIR };

export class ConfigError extends Error {}

async function loadYaml<T>(file: string, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(parsedYaml(file, await readFile(file, "utf8")));
  if (!parsed.success) throw new ConfigError(`${file}:\n${issuesOf(parsed.error)}`);
  return parsed.data;
}

/** The parser's own message may quote the file, which an outside agent may not be allowed to read. */
function parsedYaml(file: string, text: string): unknown {
  try {
    return parseYaml(text);
  } catch (e) {
    const at = e instanceof YAMLParseError ? e.linePos?.[0] : undefined;
    throw new ConfigError(`${file}: not valid YAML${e instanceof YAMLParseError ? ` (${e.code})` : ""}${at ? ` at line ${at.line}, column ${at.col}` : ""}`);
  }
}

export const issuesOf = (e: z.ZodError): string => e.issues.map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");

type PresetKind = "roles" | "panels" | "scenarios" | "evals" | "skills";

function locate(kind: PresetKind, name: string, dirs: ConfigDirs): string | undefined {
  // A name, never a path: panel files bring role and scenario names from anywhere.
  if (/[\\/]/.test(name)) return undefined;
  for (const base of [dirs.user, dirs.builtin]) {
    const file = path.join(base, kind, `${name}.yaml`);
    if (existsSync(file)) return file;
  }
  return undefined;
}

export async function loadRole(id: string, dirs: ConfigDirs = defaultDirs): Promise<Role> {
  const file = locate("roles", id, dirs);
  if (!file) throw new ConfigError(`role '${id}' not found in ${dirs.user}/roles or ${dirs.builtin}/roles`);
  return loadYaml(file, RoleSchema);
}

export async function loadScenario(id: string, dirs: ConfigDirs = defaultDirs): Promise<Scenario> {
  const file = locate("scenarios", id, dirs);
  if (!file) throw new ConfigError(`scenario '${id}' not found in ${dirs.user}/scenarios or ${dirs.builtin}/scenarios`);
  return loadYaml(file, ScenarioSchema);
}

/** A set of questions with known answers for the evaluation. */
export async function loadEvalSet(id: string, dirs: ConfigDirs = defaultDirs): Promise<EvalSet> {
  const file = ROLE_ID_RE.test(id) ? locate("evals", id, dirs) : undefined;
  if (!file) throw new ConfigError(`question set '${id}' not found in ${dirs.user}/evals or ${dirs.builtin}/evals`);
  return loadYaml(file, EvalSetSchema);
}

/** The bundled skills and the original texts of the built-in roles they are written for. */
export async function loadSkills(dirs: ConfigDirs = defaultDirs): Promise<SkillSet> {
  const builtin = { builtin: dirs.builtin, user: dirs.builtin };
  const [skills, roles] = await Promise.all([
    listPresets("skills", builtin).then((ids) => Promise.all(ids.map((id) => loadYaml(path.join(dirs.builtin, "skills", `${id}.yaml`), SkillSchema)))),
    listPresets("roles", builtin).then((ids) => Promise.all(ids.map((id) => loadRole(id, builtin)))),
  ]);
  return { skills, rolePrompts: new Map(roles.map((r) => [r.id, r.prompt.trim()])) };
}

/** Checks that a panel provides what its scenario needs. */
export function checkScenario(panel: Panel, scenario: Scenario): void {
  const held = new Set(panel.participants.map((p) => p.stance).filter(Boolean));
  const missing = scenario.requires_stances.filter((s) => !held.has(s));
  if (missing.length) {
    throw new ConfigError(`scenario '${scenario.id}' needs participants with stance: ${missing.join(", ")} (set "stance" on participants)`);
  }
  for (const p of panel.participants) {
    if (p.stance && !scenario.stances[p.stance]) {
      throw new ConfigError(`participant '${p.id}' has stance '${p.stance}', unknown to scenario '${scenario.id}' (known: ${Object.keys(scenario.stances).join(", ") || "none"})`);
    }
  }
}

/** Loads a panel by preset name or by path to a YAML file, plus all roles and the scenario it uses. */
export async function loadPanel(
  nameOrPath: string,
  dirs: ConfigDirs = defaultDirs,
  scenarioOverride?: string,
): Promise<{ panel: Panel; roles: Map<string, Role>; scenario: Scenario }> {
  const byPath = nameOrPath.endsWith(".yaml") || nameOrPath.endsWith(".yml");
  const file = byPath ? path.resolve(nameOrPath) : locate("panels", nameOrPath, dirs);
  if (!file || !existsSync(file)) throw new ConfigError(`panel '${nameOrPath}' not found`);
  const panel = await loadYaml(file, PanelSchema);
  delete panel.id;
  if (!byPath) panel.id = nameOrPath;
  if (scenarioOverride) panel.scenario = scenarioOverride;
  return { panel, ...(await panelParts(panel, dirs)) };
}

/** The roles and the scenario a panel names, checked against it. */
export async function panelParts(panel: Panel, dirs: ConfigDirs = defaultDirs): Promise<{ roles: Map<string, Role>; scenario: Scenario }> {
  const roles = new Map<string, Role>();
  for (const p of panel.participants) {
    if (!roles.has(p.role)) roles.set(p.role, await loadRole(p.role, dirs));
  }
  const scenario = await loadScenario(panel.scenario, dirs);
  checkScenario(panel, scenario);
  return { roles, scenario };
}

export async function listPresets(kind: PresetKind, dirs: ConfigDirs = defaultDirs): Promise<string[]> {
  const names = new Set<string>();
  for (const base of [dirs.builtin, dirs.user]) {
    const dir = path.join(base, kind);
    if (!existsSync(dir)) continue;
    for (const f of await readdir(dir)) if (f.endsWith(".yaml")) names.add(f.replace(/\.yaml$/, ""));
  }
  return [...names].sort();
}

/** Where a preset comes from: shipped only, the person's own, or the person's copy of a shipped one. */
export function presetSource(kind: PresetKind, id: string, dirs: ConfigDirs = defaultDirs): "builtin" | "user" | "override" {
  const user = existsSync(path.join(dirs.user, kind, `${id}.yaml`));
  const builtin = existsSync(path.join(dirs.builtin, kind, `${id}.yaml`));
  return user ? (builtin ? "override" : "user") : "builtin";
}

export const ROLE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** Saves a role to the user folder; a shipped role with the same id is overridden, not changed. */
export async function saveUserRole(role: Role, dirs: ConfigDirs = defaultDirs): Promise<void> {
  if (!ROLE_ID_RE.test(role.id)) throw new ConfigError("role id: lowercase letters, digits, - and _ only");
  const parsed = RoleSchema.parse(role);
  const dir = path.join(dirs.user, "roles");
  await mkdir(dir, { recursive: true });
  const body: Record<string, string> = { id: parsed.id, title: parsed.title };
  if (parsed.summary?.trim()) body.summary = parsed.summary.trim();
  if (parsed.icon) body.icon = parsed.icon;
  body.prompt = parsed.prompt.trim() + "\n";
  await writeFile(path.join(dir, `${parsed.id}.yaml`), stringifyYaml(body), "utf8");
}

/** Removes the person's file for a role: a shipped role returns to its original text. */
export async function deleteUserRole(id: string, dirs: ConfigDirs = defaultDirs): Promise<void> {
  if (!ROLE_ID_RE.test(id)) throw new ConfigError("bad role id");
  await rm(path.join(dirs.user, "roles", `${id}.yaml`), { force: true });
}
