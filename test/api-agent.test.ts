import { mkdir, mkdtemp, stat, writeFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import type { GoogleGenAI } from "@google/genai";
import type OpenAI from "openai";
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/agents/acp-agent.js";
import { ApiAgent, apiModelFor } from "../src/agents/api-agent.js";
import { AnthropicDriver } from "../src/agents/api/anthropic.js";
import { ApiTurnError, classifyApiError, type ApiDriver } from "../src/agents/api/driver.js";
import { runFileTool } from "../src/agents/api/files.js";
import { GeminiDriver } from "../src/agents/api/gemini.js";
import { OpenAIDriver } from "../src/agents/api/openai.js";
import { ConnectionStore } from "../src/agents/connections.js";

async function sessionDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "consilium-api-"));
  await mkdir(path.join(dir, "materials"));
  await writeFile(path.join(dir, "materials", "brief.md"), "line one\nбюджет 120 тис.\nline three\n");
  await writeFile(path.join(os.tmpdir(), "consilium-outside.txt"), "secret");
  return dir;
}

describe("connection store", () => {
  it("defaults to subscription, saves keys sealed by the codec, and keeps the file private", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "consilium-conn-"));
    const file = path.join(dir, "connections.json");
    const store = new ConnectionStore(file, {}, async () => null);
    store.setCodec({ name: "rot", encrypt: (s) => [...s].reverse().join(""), decrypt: (s) => [...s].reverse().join("") });
    expect(await store.mode("claude")).toBe("subscription");
    await store.setMode("claude", "api");
    await store.saveKey("claude", "  sk-ant-test-1234 ");
    expect(await store.mode("claude")).toBe("api");
    expect(await store.key("claude")).toEqual({ key: "sk-ant-test-1234", source: "saved" });
    expect(await readFile(file, "utf8")).not.toContain("sk-ant-test-1234");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await store.status("claude")).toMatchObject({ mode: "api", keySource: "saved", keyTail: "1234", encrypted: true });

    // A key sealed by the desktop keychain cannot be read by a plain CLI run.
    await expect(new ConnectionStore(file, {}, async () => null).key("claude")).rejects.toThrow(/save it again/);

    await store.removeKey("claude");
    expect(await store.key("claude")).toBeNull();
  });

  it("falls back to the provider's environment variable", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "consilium-conn-"));
    const store = new ConnectionStore(path.join(dir, "c.json"), { GOOGLE_API_KEY: "AIza-env-9876" }, async () => null);
    expect(await store.key("gemini")).toEqual({ key: "AIza-env-9876", source: "env" });
    expect(await store.status("gemini")).toMatchObject({ keySource: "env", keyTail: "9876" });
    expect(await store.key("gpt")).toBeNull();
    // The desktop app reads the variables from the login shell and hands them over later.
    store.setEnv({ OPENAI_API_KEY: "sk-shell-5555", PATH: "/bin" });
    expect(await store.key("gpt")).toEqual({ key: "sk-shell-5555", source: "env" });
    expect(await store.key("gemini")).toBeNull();
  });
});

describe("keychain keys", () => {
  it("reads a keychain item named after the variable, before the environment variable", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "consilium-conn-"));
    const asked: string[] = [];
    const keychain = async (service: string) => (asked.push(service), service === "OPENAI_API_KEY" ? "sk-keychain-4242" : null);
    const store = new ConnectionStore(path.join(dir, "c.json"), { OPENAI_API_KEY: "sk-env-1111" }, keychain);
    expect(await store.key("gpt")).toEqual({ key: "sk-keychain-4242", source: "keychain" });
    expect(await store.status("gpt")).toMatchObject({ keySource: "keychain", keyTail: "4242", encrypted: true });
    expect(await store.key("gemini")).toBeNull();
    expect(asked).toContain("GEMINI_API_KEY");
    expect(asked).toContain("GOOGLE_API_KEY");
    // A key saved in Consilium still wins.
    await store.saveKey("gpt", "sk-saved-0000");
    expect(await store.key("gpt")).toMatchObject({ source: "saved" });
  });
});

describe("file tools", () => {
  it("lists, reads in parts and searches inside the session folder only", async () => {
    const dir = await sessionDir();
    const list = await runFileTool("list_files", { path: "." }, dir);
    expect(list.output).toContain("materials/brief.md");
    const part = await runFileTool("read_file", { path: "materials/brief.md", offset: 2, limit: 1 }, dir);
    expect(part.output).toContain("2\tбюджет 120 тис.");
    expect(part.output).toContain("pass offset 3");
    const found = await runFileTool("search_files", { pattern: "БЮДЖЕТ" }, dir);
    expect(found.output).toBe("materials/brief.md:2: бюджет 120 тис.");
    const out = await runFileTool("read_file", { path: "../consilium-outside.txt" }, dir);
    expect(out).toMatchObject({ isError: true });
    expect(out.output).toMatch(/Access denied/);
    expect((await runFileTool("read_file", { path: "/etc/hosts" }, dir)).isError).toBe(true);
    expect((await runFileTool("read_file", { path: "nope.md" }, dir)).output).toMatch(/Not found/);
  });
});

describe("api models", () => {
  it("keeps API model ids and replaces CLI aliases with the default", () => {
    expect(apiModelFor("claude", "claude-sonnet-5-5")).toBe("claude-sonnet-5-5");
    expect(apiModelFor("claude", "opus")).toBe("claude-opus-5-5");
    expect(apiModelFor("gpt", "gpt-5.5-codex/high")).toBe("gpt-6.2-astra");
    expect(apiModelFor("gemini", undefined)).toBe("gemini-3.1-pro-preview");
  });

  it("classifies key and quota errors", () => {
    expect(classifyApiError({ status: 401, message: "invalid x-api-key" }).kind).toBe("auth");
    expect(classifyApiError({ status: 429, message: "slow down" }).kind).toBe("rate_limit");
    expect(classifyApiError(new ApiTurnError("timeout", "late")).kind).toBe("timeout");
  });
});

describe("ApiAgent", () => {
  it("rolls back a failed turn so the next one starts from a clean history", async () => {
    const history: string[] = [];
    let fail = true;
    const driver: ApiDriver = {
      model: "m",
      get historyLength() {
        return history.length;
      },
      rollback: (n) => void (history.length = n),
      async turn(prompt) {
        history.push(prompt);
        if (fail) throw Object.assign(new Error("Too many requests"), { status: 429 });
        history.push("answer");
        return { text: "answer", usage: { inputTokens: 10, outputTokens: 2 } };
      },
    };
    const agent = new ApiAgent("a", driver, os.tmpdir());
    const bad = await agent.send("q1");
    expect(bad).toMatchObject({ ok: false, error: { kind: "rate_limit" } });
    expect(history).toEqual([]);
    fail = false;
    const good = await agent.send("q2");
    expect(good).toMatchObject({ ok: true, text: "answer" });
    expect(agent.usage).toEqual({ inputTokens: 10, outputTokens: 2 });
  });

  it("times out a turn that does not finish", async () => {
    const driver: ApiDriver = {
      model: "m",
      historyLength: 0,
      rollback: () => {},
      turn: (_p, ctx) => new Promise((_r, reject) => ctx.signal.addEventListener("abort", () => reject(new Error("aborted")))),
    };
    const r = await new ApiAgent("a", driver, os.tmpdir()).send("q", { timeoutMs: 20 });
    expect(r.error?.kind).toBe("timeout");
  });
});

/** A fake stream with the SDK helpers the drivers use: `.on(event, fn)` and a final value. */
function fakeStream<T>(final: T, deltas: [string, unknown][] = []) {
  const handlers = new Map<string, (x: unknown) => void>();
  return {
    on(event: string, fn: (x: unknown) => void) {
      handlers.set(event, fn);
      return this;
    },
    async finalMessage() {
      for (const [e, d] of deltas) handlers.get(e)?.(d);
      return final;
    },
    async finalResponse() {
      for (const [e, d] of deltas) handlers.get(e)?.(d);
      return final;
    },
  };
}

describe("provider drivers", () => {
  it("Claude: runs a file tool, then returns the final text and keeps the exchange", async () => {
    const dir = await sessionDir();
    const requests: { messages: unknown[]; tools: { name: string }[] }[] = [];
    const replies = [
      { content: [{ type: "tool_use", id: "t1", name: "read_file", input: { path: "materials/brief.md" } }], stop_reason: "tool_use", usage: { input_tokens: 5, output_tokens: 3 } },
      { content: [{ type: "text", text: "Бюджет 120 тис." }], stop_reason: "end_turn", usage: { input_tokens: 9, output_tokens: 4 } },
    ];
    const client = {
      beta: {
        messages: {
          stream: (body: { messages: unknown[]; tools: { name: string }[] }) => {
            requests.push(structuredClone(body));
            const r = replies.shift()!;
            return fakeStream(r, r.stop_reason === "end_turn" ? [["text", "Бюджет 120 тис."]] : []);
          },
        },
      },
    } as unknown as Anthropic;
    const agent = new ApiAgent("claude", new AnthropicDriver("k", "claude-opus-5-5", client), dir);
    const events: AgentEvent[] = [];
    const r = await agent.send("Який бюджет?", { onEvent: (e) => events.push(e) });
    expect(r).toMatchObject({ ok: true, text: "Бюджет 120 тис." });
    expect(requests[0]!.tools.map((t) => t.name)).toEqual(["web_search", "web_fetch", "list_files", "read_file", "search_files"]);
    const toolResult = (requests[1]!.messages[2] as { content: { content: string }[] }).content[0]!.content;
    expect(toolResult).toContain("бюджет 120 тис.");
    expect(events.some((e) => e.type === "tool_call" && e.title === "Read materials/brief.md")).toBe(true);
    expect(agent.usage).toEqual({ inputTokens: 14, outputTokens: 7 });
  });

  it("GPT: answers function calls with function_call_output and stores nothing server-side", async () => {
    const dir = await sessionDir();
    const bodies: { input: { type?: string; output?: string }[]; store: boolean }[] = [];
    const replies = [
      { status: "completed", output: [{ type: "function_call", call_id: "c1", name: "search_files", arguments: JSON.stringify({ pattern: "бюджет" }) }], output_text: "", usage: { input_tokens: 4, output_tokens: 1 } },
      { status: "completed", output: [{ type: "message", content: [] }], output_text: "120 тис.", usage: { input_tokens: 6, output_tokens: 2 } },
    ];
    const client = {
      responses: {
        stream: (body: { input: { type?: string; output?: string }[]; store: boolean }) => {
          bodies.push(structuredClone(body));
          return fakeStream(replies.shift()!);
        },
      },
    } as unknown as OpenAI;
    const r = await new ApiAgent("gpt", new OpenAIDriver("k", "gpt-6.2-astra", client), dir).send("q");
    expect(r).toMatchObject({ ok: true, text: "120 тис." });
    expect(bodies[0]!.store).toBe(false);
    expect(bodies[1]!.input.at(-1)).toMatchObject({ type: "function_call_output", output: "materials/brief.md:2: бюджет 120 тис." });
  });

  it("Gemini: replays the model content and sends function responses", async () => {
    const dir = await sessionDir();
    const calls: { contents: { role: string; parts: unknown[] }[] }[] = [];
    const replies = [
      { candidates: [{ content: { role: "model", parts: [{ functionCall: { id: "f1", name: "list_files", args: { path: "." } }, thoughtSignature: "sig" }] } }] },
      { candidates: [{ content: { role: "model", parts: [{ text: "Є бриф." }] }, groundingMetadata: { webSearchQueries: ["pnpm"] } }] },
    ];
    const ai = {
      models: {
        generateContent: async (req: { contents: { role: string; parts: unknown[] }[] }) => {
          calls.push(structuredClone(req));
          return replies.shift()!;
        },
      },
    } as unknown as GoogleGenAI;
    const events: AgentEvent[] = [];
    const r = await new ApiAgent("gemini", new GeminiDriver("k", "gemini-3.1-pro-preview", ai), dir).send("q", { onEvent: (e) => events.push(e) });
    expect(r).toMatchObject({ ok: true, text: "Є бриф." });
    expect(calls[1]!.contents[1]).toMatchObject({ role: "model", parts: [{ thoughtSignature: "sig" }] });
    expect(JSON.stringify(calls[1]!.contents[2])).toContain("materials/brief.md");
    expect(events.some((e) => e.type === "tool_call" && e.title === "Web search: pnpm")).toBe(true);
  });
});

describe("closing an API agent", () => {
  it("aborts the request in flight and takes no more turns", async () => {
    let turns = 0;
    const driver: ApiDriver = {
      model: "m",
      historyLength: 0,
      rollback: () => {},
      turn: (_prompt, ctx) => {
        turns++;
        return new Promise((_, reject) => ctx.signal.addEventListener("abort", () => reject(new Error("aborted"))));
      },
    };
    const agent = new ApiAgent("a", driver, os.tmpdir());
    const turn = agent.send("q", { timeoutMs: 1000 });
    await agent.close();
    expect(await turn).toMatchObject({ ok: false, error: { kind: "cancelled" } });
    expect(await agent.send("q")).toMatchObject({ ok: false, error: { kind: "cancelled" } });
    expect(turns).toBe(1);
  });
});
