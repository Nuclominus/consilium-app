import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_DIR, ConfigError, listPresets, loadPanel } from "../src/config/load.js";

describe("config", () => {
  it("loads every built-in panel with its roles", async () => {
    const dirs = { builtin: BUILTIN_DIR, user: "/nonexistent" };
    for (const name of await listPresets("panels", dirs)) {
      const { panel, roles } = await loadPanel(name, dirs);
      expect(panel.participants.length).toBeGreaterThanOrEqual(2);
      for (const p of panel.participants) expect(roles.get(p.role)?.title).toBeTruthy();
    }
  });

  it("lets user presets override built-in ones", async () => {
    const user = await mkdtemp(path.join(os.tmpdir(), "consilium-cfg-"));
    await mkdir(path.join(user, "roles"), { recursive: true });
    await writeFile(path.join(user, "roles", "skeptic.yaml"), "id: skeptic\ntitle: Мій скептик\nprompt: x\n");
    const { roles } = await loadPanel("expert", { builtin: BUILTIN_DIR, user });
    expect(roles.get("skeptic")?.title).toBe("Мій скептик");
  });

  it("reports schema errors with the file and path", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "consilium-cfg-"));
    const file = path.join(dir, "bad.yaml");
    await writeFile(file, "name: bad\nmoderator: { provider: claude }\nparticipants:\n  - { id: a, provider: mistral, role: analyst }\n");
    await expect(loadPanel(file, { builtin: BUILTIN_DIR, user: dir })).rejects.toThrow(ConfigError);
    await expect(loadPanel(file, { builtin: BUILTIN_DIR, user: dir })).rejects.toThrow(/participants/);
  });

  it("rejects unknown roles and duplicate ids", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "consilium-cfg-"));
    const dup = path.join(dir, "dup.yaml");
    await writeFile(dup, "name: d\nmoderator: { provider: claude }\nparticipants:\n  - { id: a, provider: claude, role: analyst }\n  - { id: a, provider: gemini, role: skeptic }\n");
    await expect(loadPanel(dup, { builtin: BUILTIN_DIR, user: dir })).rejects.toThrow(/duplicate/);
    const unk = path.join(dir, "unk.yaml");
    await writeFile(unk, "name: u\nmoderator: { provider: claude }\nparticipants:\n  - { id: a, provider: claude, role: nobody }\n  - { id: b, provider: gemini, role: skeptic }\n");
    await expect(loadPanel(unk, { builtin: BUILTIN_DIR, user: dir })).rejects.toThrow(/role 'nobody' not found/);
  });
});
