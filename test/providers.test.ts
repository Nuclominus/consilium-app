import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CLAUDE_ISOLATION_ENV, CLAUDE_SESSION_META, claude, codexAcpEnv, codexConfig, codexExecArgs, gpt, tomlInline } from "../src/agents/providers.js";
import { currentModeId } from "../src/agents/acp-agent.js";

describe("GPT (Codex) provider", () => {
  it("starts codex-acp in the consilium permission profile, without API keys or a login browser", () => {
    const env = codexAcpEnv("gpt-5.5");
    expect(env.INITIAL_AGENT_MODE).toBe("permission-profile:consilium");
    expect(gpt.acpRequiredMode).toBe("permission-profile:consilium");
    expect(env.NO_BROWSER).toBe("1");
    expect("OPENAI_API_KEY" in env && env.OPENAI_API_KEY === undefined).toBe(true);
    expect("CODEX_API_KEY" in env && env.CODEX_API_KEY === undefined).toBe(true);
    const cfg = JSON.parse(env.CODEX_CONFIG!);
    expect(cfg.model).toBe("gpt-5.5");
    expect(cfg.web_search).toBe("live");
    expect(cfg.permissions).toBeUndefined();
    expect(env.CODEX_PATH).toMatch(/bin\/codex-with-overrides\.mjs$/);
    const startup: string[] = JSON.parse(env.CONSILIUM_CODEX_OVERRIDES!);
    expect(startup).toContain('default_permissions="consilium"');
    expect(startup.some((a) => a.startsWith("permissions="))).toBe(true);
  });

  it("reads only the session folder and turns off the user's Codex extensions", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cfg = codexConfig() as Record<string, any>;
    expect(cfg.model).toBeUndefined();
    expect(cfg.default_permissions).toBe("consilium");
    const fs = cfg.permissions.consilium.filesystem;
    expect(cfg.permissions.consilium.extends).toBe(":read-only");
    expect(fs[":root"]).toBe("deny");
    expect(fs[":workspace_roots"]).toEqual({ ".": "read" });
    expect(cfg.skills).toEqual({ include_instructions: false, bundled: { enabled: false } });
    expect(cfg.plugins._default.enabled).toBe(false);
    expect(cfg.features).toEqual({ apps: false, hooks: false, memories: false });
    expect(cfg.project_doc_max_bytes).toBe(0);
    expect(cfg.developer_instructions).toMatch(/read any file inside the current working directory/);
  });

  it("passes the same config to codex exec as TOML overrides", () => {
    const args = codexExecArgs("hi", "/tmp/out.txt", "gpt-5.5");
    expect(args.slice(0, 3)).toEqual(["exec", "--skip-git-repo-check", "--ephemeral"]);
    expect(args).toContain('web_search="live"');
    expect(args).toContain('default_permissions="consilium"');
    expect(args.find((a) => a.startsWith("permissions="))).toBe(
      'permissions={ consilium = { extends = ":read-only", filesystem = { ":root" = "deny", ":minimal" = "read", ":workspace_roots" = { "." = "read" } } } }',
    );
    expect(args).not.toContain("--sandbox");
    expect(args.slice(-3)).toEqual(["-m", "gpt-5.5", "hi"]);
  });

  it("formats TOML inline values", () => {
    expect(tomlInline({ a: 1, "b.c": [true, "x"] })).toBe('{ a = 1, "b.c" = [true, "x"] }');
  });

  it("reads the current mode from modes or the mode config option", () => {
    expect(currentModeId({ modes: { currentModeId: "read-only" } })).toBe("read-only");
    expect(currentModeId({ configOptions: [{ id: "mode", currentValue: "agent" }] })).toBe("agent");
    expect(currentModeId({})).toBeUndefined();
  });
});

describe("codex wrapper", () => {
  it("appends the overrides to the arguments", async () => {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { CODEX_WRAPPER } = await import("../src/agents/providers.js");
    const { stdout } = await promisify(execFile)(process.execPath, [CODEX_WRAPPER, "app-server"], {
      env: { ...process.env, CONSILIUM_CODEX_BIN: "echo", CONSILIUM_CODEX_OVERRIDES: JSON.stringify(["-c", "a=1"]) },
    });
    expect(stdout.trim()).toBe("app-server -c a=1");
  });
});

describe("Claude provider isolation", () => {
  it("turns off auto memory and claude.ai connectors in the session options and the adapter env", async () => {
    const o = CLAUDE_SESSION_META.claudeCode.options;
    expect(o.settingSources).toEqual([]);
    expect(o.settings.autoMemoryEnabled).toBe(false);
    expect(o.strictMcpConfig).toBe(true);
    expect(CLAUDE_ISOLATION_ENV).toEqual({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", ENABLE_CLAUDEAI_MCP_SERVERS: "false" });
    // On PATH, so that resolveAcp does not install the adapter through npx.
    const bin = await mkdtemp(path.join(os.tmpdir(), "consilium-bin-"));
    await writeFile(path.join(bin, "claude-agent-acp"), "#!/bin/sh\n", { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    const launch = await claude.resolveAcp().finally(() => vi.unstubAllEnvs());
    expect(launch.command).toBe("claude-agent-acp");
    expect(launch.env).toMatchObject(CLAUDE_ISOLATION_ENV);
    expect("ANTHROPIC_API_KEY" in launch.env! && launch.env!.ANTHROPIC_API_KEY === undefined).toBe(true);
  });

  it("keeps the isolation when a model is chosen", () => {
    const o = (claude.acpSessionMetaFor!("opus") as typeof CLAUDE_SESSION_META).claudeCode.options;
    expect(o.strictMcpConfig).toBe(true);
    expect(o.settings.autoMemoryEnabled).toBe(false);
  });

  it("lets only the research session spawn read-only researcher subagents", () => {
    expect(CLAUDE_SESSION_META.claudeCode.options.disallowedTools).toEqual(expect.arrayContaining(["Task", "Agent"]));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const o = (claude.acpSessionMetaFor!("opus", { subagents: true }) as any).claudeCode.options;
    expect(o.disallowedTools).not.toContain("Agent");
    expect(o.disallowedTools).not.toContain("Task");
    expect(o.disallowedTools).toEqual(expect.arrayContaining(["Bash", "Edit", "Write"]));
    expect(o.agents.researcher.tools).toEqual(["WebSearch", "WebFetch", "Read", "Grep", "Glob"]);
    expect(o.settingSources).toEqual([]);
    expect(o.settings.permissions.ask).toEqual(["Read", "Grep", "Glob"]);
    expect(o.model).toBe("opus");
  });
});
