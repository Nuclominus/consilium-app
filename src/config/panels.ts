import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { parseDocument, stringify, type Document } from "yaml";
import { oneAtATime, writeFileAtomic } from "../storage/json-file.js";
import { BUILTIN_DIR, ConfigError, issuesOf, listPresets, loadPanel, panelParts, presetSource, USER_DIR, type ConfigDirs } from "./load.js";
import { PanelSchema, type Panel } from "./schema.js";

const defaultDirs: ConfigDirs = { builtin: BUILTIN_DIR, user: USER_DIR };

/** What the app's form changes in a panel; undefined leaves a field as it is. */
export type PanelEdit = { name: string } & Partial<Pick<Panel, "scenario" | "rounds" | "anonymous_critique" | "depth" | "moderator" | "participants" | "spaces">>;

const fileOf = (id: string, dirs: ConfigDirs) => path.join(dirs.user, "panels", `${id}.yaml`);

/** Names and ids are checked and the file written in one go, so two saves cannot take the same ones. */
const inTurn = <T>(dirs: ConfigDirs, change: () => Promise<T>): Promise<T> => oneAtATime(path.join(dirs.user, "panels"), change);

/** Saves a line-up as a new panel and returns its id. `taken`: ids old sessions remember, not to be given again. */
export function createPanel(edit: PanelEdit, opts: { from?: string; taken?: string[] } = {}, dirs: ConfigDirs = defaultDirs): Promise<string> {
  return inTurn(dirs, async () => {
    const name = await freeName(edit.name, dirs);
    const base = opts.from ? (await loadPanel(opts.from, dirs)).panel : undefined;
    const panel = await checked({ ...base, spaces: undefined, ...defined(edit), name }, dirs);
    const id = await newId(name, opts.taken, dirs);
    await write(id, stringify(panel), dirs);
    return id;
  });
}

/** Changes the person's panel in its file; comments and settings the form does not know stay. */
export function updatePanel(id: string, edit: PanelEdit, dirs: ConfigDirs = defaultDirs): Promise<void> {
  return inTurn(dirs, async () => {
    await mustBeOwn(id, dirs);
    const name = await freeName(edit.name, dirs, id);
    const { panel } = await loadPanel(id, dirs);
    const doc = parse(await readFile(fileOf(id, dirs), "utf8"));
    for (const [key, value] of Object.entries({ ...defined(edit), name })) {
      if (JSON.stringify(panel[key as keyof Panel]) !== JSON.stringify(value)) doc.set(key, value);
    }
    await checked(doc.toJS(), dirs);
    await write(id, doc.toString(), dirs);
  });
}

/** Sessions and series keep their own copy of the panel, so they do not need the file. */
export function deletePanel(id: string, dirs: ConfigDirs = defaultDirs): Promise<void> {
  return inTurn(dirs, async () => {
    await mustBeOwn(id, dirs);
    await rm(fileOf(id, dirs), { force: true });
  });
}

/** Adds a panel from YAML text. It is always a new one: a name that is taken gets a number. */
export function importPanel(text: string, opts: { taken?: string[] } = {}, dirs: ConfigDirs = defaultDirs): Promise<{ id: string; name: string }> {
  return inTurn(dirs, async () => {
    if (!text.trim()) throw new ConfigError("the file is empty");
    const given = await checked(parse(text).toJS(), dirs);
    const wanted = given.name.trim();
    if (!wanted) throw new ConfigError("the panel needs a name");
    if (given.language.length > MAX_LANGUAGE || !LANGUAGE.test(given.language)) throw new ConfigError("language: a language name or code, up to 40 letters");
    const names = await namesInUse(dirs);
    let name = wanted;
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${wanted} ${n}`;
    const id = await newId(name, opts.taken, dirs);
    // Written from the checked values, not the file's text. The headless transport does not keep an agent's
    // reading inside the session folder, and the spaces of another computer are not here.
    const participants = given.participants.map((p) => ({ ...p, transport: undefined }));
    await write(id, stringify({ ...given, name, transport: "acp", participants, spaces: undefined }), dirs);
    return { id, name };
  });
}

/** The language goes into every prompt, so a file must not bring sentences in it. */
const LANGUAGE = /^[\p{L}\p{M}]+(?:[ _-][\p{L}\p{M}\d]+){0,2}$/u;
const MAX_LANGUAGE = 40;

function parse(text: string): Document {
  const doc = parseDocument(text);
  const [error] = doc.errors;
  if (error) throw new ConfigError(`not valid YAML: ${error.message}`);
  return doc;
}

/** The panel as it would load: its fields, roles and scenario are all there. */
async function checked(raw: unknown, dirs: ConfigDirs): Promise<Panel> {
  const parsed = PanelSchema.safeParse(raw);
  if (!parsed.success) throw new ConfigError(issuesOf(parsed.error).trim());
  await panelParts(parsed.data, dirs);
  delete parsed.data.id;
  return parsed.data;
}

async function mustBeOwn(id: string, dirs: ConfigDirs): Promise<void> {
  if (!(await listPresets("panels", dirs)).includes(id)) throw new ConfigError(`no such panel: ${id}`);
  if (presetSource("panels", id, dirs) === "builtin") throw new ConfigError("a built-in panel cannot be changed");
}

async function freeName(given: string, dirs: ConfigDirs, own?: string): Promise<string> {
  const name = given.trim();
  if (!name) throw new ConfigError("the panel needs a name");
  if ((await namesInUse(dirs, own)).has(name.toLowerCase())) throw new ConfigError(`a panel named '${name}' already exists`);
  return name;
}

async function namesInUse(dirs: ConfigDirs, except?: string): Promise<Set<string>> {
  const names = new Set<string>();
  for (const id of await listPresets("panels", dirs)) {
    if (id === except) continue;
    // The app does not show a file it cannot load, so its name is free.
    const loaded = await loadPanel(id, dirs).catch(() => null);
    if (loaded) names.add(loaded.panel.name.trim().toLowerCase());
  }
  return names;
}

async function newId(name: string, taken: string[] = [], dirs: ConfigDirs): Promise<string> {
  const used = new Set([...(await listPresets("panels", dirs)), ...taken].map((x) => x.normalize("NFC").toLowerCase()));
  const base =
    name
      .normalize("NFC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .slice(0, 40)
      .replace(/^-+|-+$/g, "") || "panel";
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}

async function write(id: string, text: string, dirs: ConfigDirs): Promise<void> {
  await mkdir(path.join(dirs.user, "panels"), { recursive: true });
  await writeFileAtomic(fileOf(id, dirs), text);
}

const defined = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
