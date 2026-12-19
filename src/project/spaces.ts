import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { USER_DIR } from "../config/load.js";
import { slug } from "../materials/materials.js";
import { DEFAULT_BUDGET_KB } from "./pack.js";

/**
 * A space is a project folder the person added to Consilium. Chats are grouped by space, and
 * each space has its own librarian settings: when a question is asked in a space (or the space
 * is @-mentioned), a librarian with these settings picks the context from that folder.
 */
export interface Space {
  id: string;
  name: string;
  /** Absolute path of the project folder. */
  path: string;
  selection: "librarian" | "keyword";
  /** Text budget of this space's pack, one of BUDGET_STOPS. */
  budgetKb: number;
  /** Images and PDFs may go in, outside the text budget. */
  assets: boolean;
  agentNotes: boolean;
  createdAt: string;
}

/**
 * Budget stops offered in the settings. Above 512 KB every seat needs a ~1M-token context window
 * (Claude and Gemini have it; Codex has it only when it is switched on).
 */
export const BUDGET_STOPS = [160, 320, 512, 1024, 2048];

export const SPACES_FILE = path.join(USER_DIR, "spaces.json");

export type SpacePatch = Partial<Pick<Space, "name" | "selection" | "budgetKb" | "assets" | "agentNotes">>;

export class SpaceError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Spaces in one JSON file; writes go through a temp file so a crash cannot leave half a file. */
export class SpaceStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly file = SPACES_FILE) {}

  async list(): Promise<Space[]> {
    try {
      const v = JSON.parse(await readFile(this.file, "utf8")) as { spaces?: unknown };
      return Array.isArray(v.spaces) ? (v.spaces as Space[]).filter((s) => s && typeof s.id === "string" && typeof s.path === "string") : [];
    } catch {
      return [];
    }
  }

  async get(id: string): Promise<Space | null> {
    return (await this.list()).find((s) => s.id === id) ?? null;
  }

  /** Adds a folder; the same folder twice returns the space it already has. */
  add(input: { path: string; name?: string }): Promise<Space> {
    return this.change(async (spaces) => {
      if (!path.isAbsolute(input.path)) throw new SpaceError(400, "project folder must be an absolute path");
      const dir = path.resolve(input.path);
      const st = await stat(dir).catch(() => null);
      if (!st?.isDirectory()) throw new SpaceError(400, `project folder not found: ${dir}`);
      const have = spaces.find((s) => s.path === dir);
      if (have) return { spaces, result: have };
      const name = input.name?.trim() || path.basename(dir) || dir;
      const space: Space = {
        id: `${slug(name, 24) || "space"}-${randomBytes(3).toString("hex")}`,
        name,
        path: dir,
        selection: "librarian",
        budgetKb: DEFAULT_BUDGET_KB,
        assets: false,
        agentNotes: false,
        createdAt: new Date().toISOString(),
      };
      return { spaces: [...spaces, space], result: space };
    });
  }

  update(id: string, patch: SpacePatch): Promise<Space> {
    return this.change(async (spaces) => {
      const i = spaces.findIndex((s) => s.id === id);
      if (i < 0) throw new SpaceError(404, "no such space");
      if (patch.budgetKb !== undefined && !BUDGET_STOPS.includes(patch.budgetKb)) throw new SpaceError(400, `budget must be one of ${BUDGET_STOPS.join(", ")} KB`);
      const next = { ...spaces[i]!, ...patch, ...(patch.name !== undefined ? { name: patch.name.trim() || spaces[i]!.name } : {}) };
      return { spaces: spaces.map((s, j) => (j === i ? next : s)), result: next };
    });
  }

  /** Forgets the space; its chats stay on disk and show under "Recent". */
  remove(id: string): Promise<boolean> {
    return this.change(async (spaces) => ({ spaces: spaces.filter((s) => s.id !== id), result: spaces.some((s) => s.id === id) }));
  }

  private change<T>(fn: (spaces: Space[]) => Promise<{ spaces: Space[]; result: T }>): Promise<T> {
    const run = this.queue.then(async () => {
      const { spaces, result } = await fn(await this.list());
      await mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify({ spaces }, null, 2));
      await rename(tmp, this.file);
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }
}
