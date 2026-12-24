import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, openSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { AGENT_API_FILE, readAgentApi, type AgentApiInfo } from "./discovery.js";

/**
 * `consilium mcp`: a stdio MCP server that lets any MCP client (Claude Code, Claude Desktop,
 * Codex, Antigravity CLI...) start a consilium in the running Consilium app, wait for it and get the
 * report. It holds no state: everything goes to the app's /api/agent/* over 127.0.0.1.
 *
 * Plain JSON-RPC over newline-delimited stdio, as the MCP spec defines it; no SDK, so the app
 * bundle stays small.
 */

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "consilium", title: "Consilium", version: "0.8.0" };

const INSTRUCTIONS = `Consilium runs a role-play discussion of one question between several AI agents (Claude, Gemini, GPT) on this computer (in the Consilium app if it is open, otherwise in a background server with no window): independent answers, cross-critique, then a moderator's report.
Use it when the person asks for a consilium, a second opinion from several models, or a structured debate.
If you work in a project, pass \`context\` to consilium_start: you pick the files the participants read.
Flow: consilium_options (scenarios, panels, spaces) -> consilium_start -> consilium_wait, repeated until status is done, stopped, failed or interrupted. A consilium takes minutes (fast) to half an hour (deep).
While it runs you can steer it with consilium_note: to "all" reaches the participants before the next critique round; to "moderator" reaches only the moderator, for how to judge the answers in the report. To brief the moderator from the start, pass moderatorBrief to consilium_start.
If status is "interrupted", the app closed or the run failed midway: the answers so far are saved, and the person can press Continue in the app. Tell them; do not start the same consilium again without asking.
If status is "review", the person must approve the project context in the app first: tell them, then keep waiting.
After the report you can ask one participant or the moderator a follow-up question with consilium_ask: they remember the discussion, it takes one turn, and the report does not change.
Give the person the report link (consilium://...) from the result: it opens the report in the app.`;

const StartArgs = z.object({
  question: z.string().min(1).describe("The question or task for the consilium, with all the context the agents need. Its language sets the discussion language."),
  scenario: z.string().optional().describe("Scenario id from consilium_options, e.g. standard, debate, devils-advocate, expert-panel. Overrides the panel's own."),
  panel: z.string().optional().describe("Panel id from consilium_options (who sits at the table). Default: the panel named like the scenario if there is one (debate needs its pro/con line-up), otherwise expert."),
  depth: z.enum(["fast", "standard", "deep"]).optional().describe("fast: few minutes; deep: long, more critique rounds."),
  rounds: z.number().int().min(0).max(5).optional().describe("Critique rounds; overrides the depth's."),
  language: z.string().optional().describe("Discussion language, if it should differ from the question's."),
  files: z.array(z.string()).optional().describe("Absolute paths of files or folders the agents should read."),
  urls: z.array(z.string()).optional().describe("Web pages the agents should read."),
  space: z
    .string()
    .optional()
    .describe("A Consilium space by id, name or folder path: the app's librarian picks project context and the person approves it in the app before the start. Use `context` instead when you already know the project."),
  moderatorBrief: z
    .string()
    .optional()
    .describe("Instructions for the moderator only, e.g. what to weigh or check when judging the answers. The participants do not see them; the moderator follows them in the report."),
  cwd: z.string().optional().describe("Your working folder (absolute). The chat goes into the Consilium space of that project. Default: the folder your MCP client reports or started this server in."),
  context: z
    .object({
      project: z.string().describe("Absolute path of the project root."),
      items: z
        .array(
          z.object({
            path: z.string().describe("File path relative to the project root (or absolute inside it)."),
            lines: z.object({ from: z.number().int().min(1), to: z.number().int().min(1) }).optional().describe("Inclusive 1-based line range; omit for the whole file."),
            reason: z.string().describe("Why the participants need it, one line."),
          }),
        )
        .min(1)
        .describe("What the participants should read, most important first. Pick neutrally: include what argues against your own view too."),
      summary: z.string().optional().describe("2-4 neutral sentences about the project and the current task."),
      budgetKb: z.number().int().min(16).max(2048).optional().describe("Text budget of the pack, default 160 KB."),
    })
    .optional()
    .describe(
      "You act as the librarian: you already work in this project, so name the files the participants need. Every participant gets the same copy (with the git snapshot) and nothing else from the project; the consilium starts at once, without the app's librarian or the person's review. Secrets (.env, keys), ignored files and agent instruction files are refused.",
    ),
});

const WaitArgs = z.object({
  id: z.string().min(1).describe("Session id from consilium_start."),
  timeout_seconds: z.number().int().min(5).max(1800).optional().describe("How long to wait in this call before returning the current status (default 240). Call again while the status is preparing, review or running."),
});

const StopArgs = z.object({
  id: z.string().min(1),
  mode: z.enum(["summarize", "cancel"]).optional().describe("summarize (default): stop the discussion and let the moderator write the report from what is there; cancel: stop without a report."),
});

const StatusArgs = z.object({ id: z.string().min(1) });

const NoteArgs = z.object({
  id: z.string().min(1).describe("Session id from consilium_start."),
  text: z.string().min(1).max(4000).describe("The note, in the discussion's language."),
  to: z
    .enum(["all", "moderator"])
    .optional()
    .describe(
      "all (default): every participant gets it before the next critique round, and the moderator sees it too; if no critique round is left, only the moderator gets it. moderator: only the moderator, when it judges the answers and writes the report.",
    ),
});

const AskArgs = z.object({
  id: z.string().min(1).describe("Session id of a finished consilium."),
  to: z.string().min(1).describe("Who to ask: a participant's id from the finished consilium's `participants` (consilium_status), its letter or role title, or \"moderator\"."),
  question: z.string().min(1).max(8000).describe("The question, in the language you want the answer in."),
  timeout_seconds: z.number().int().min(5).max(1800).optional().describe("How long to wait for the answer in this call (default 240). If it is not ready by then, read it later with consilium_status."),
});

const SpaceArgs = z.object({
  path: z.string().min(1).describe("Absolute path of the project folder (its root, e.g. the git repository)."),
  name: z.string().optional().describe("Name shown in the app; default: the folder name."),
});

const TOOLS = [
  { name: "consilium_options", title: "Consilium options", description: "List the scenarios, panels, depths and spaces (projects) Consilium offers.", schema: z.object({}), readOnly: true },
  {
    name: "consilium_create_space",
    title: "Create a Consilium space",
    description:
      "Add a project folder as a space in Consilium, so its consiliums are grouped there and the app's librarian can pick context from it. Returns the existing space if the folder already is one.",
    schema: SpaceArgs,
    readOnly: false,
  },
  { name: "consilium_start", title: "Start a consilium", description: "Start a consilium in the Consilium app. Returns at once with the session id; then call consilium_wait.", schema: StartArgs, readOnly: false },
  { name: "consilium_wait", title: "Wait for a consilium", description: "Wait until the consilium finishes or the timeout passes. When done, returns the report text, the report file and a consilium:// link that opens it in the app.", schema: WaitArgs, readOnly: true },
  { name: "consilium_status", title: "Consilium status", description: "Current status of a consilium, without waiting.", schema: StatusArgs, readOnly: true },
  {
    name: "consilium_note",
    title: "Send a note to a consilium",
    description: "Add a note to a running consilium: for all participants (next critique round) or for the moderator only (the report). Accepted until the moderator starts the report.",
    schema: NoteArgs,
    readOnly: false,
  },
  {
    name: "consilium_ask",
    title: "Ask a participant after the report",
    description:
      "Ask one participant or the moderator a follow-up question about a finished consilium and wait for the answer. It uses one turn of that agent's subscription limit; the report does not change, and the question and answer appear in the app's chat and export.",
    schema: AskArgs,
    readOnly: false,
  },
  { name: "consilium_stop", title: "Stop a consilium", description: "Stop a running consilium.", schema: StopArgs, readOnly: false },
] as const;

type Json = Record<string, unknown>;
interface Rpc {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: Json;
}

export interface AgentStatus {
  id: string;
  status: "preparing" | "review" | "running" | "done" | "failed" | "stopped" | "interrupted";
  title?: string;
  question: string;
  scenario?: string;
  waitingFor?: string;
  error?: string;
  link: string;
  reportFile?: string;
  report: string | null;
  /** Whom consilium_ask can ask, once the consilium is over. */
  participants?: { seat: string; role: string }[];
  followUps?: { id: string; seat: string; question: string; status: "answering" | "answered" | "failed"; answer?: string; error?: string }[];
}

const LIVE = new Set(["preparing", "review", "running"]);

export interface BridgeOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  /** Finds the running app; by default reads ~/.config/consilium/agent-api.json. */
  locate?: () => Promise<AgentApiInfo | null>;
  /** Starts a server when neither the app nor one is running: by default `consilium serve --headless`, no window. */
  launch?: () => Promise<boolean>;
  pollMs?: number;
  /** The folder the MCP client started this server in (Claude Code: the project); defaults to process.cwd(). */
  cwd?: string;
  /** Scripted demo agents in every start (tests and trying the bridge). */
  demo?: boolean;
}

class ToolError extends Error {}

export function runBridge(opts: BridgeOptions = {}): Promise<void> {
  const input = opts.input ?? process.stdin;
  const output = opts.output ?? process.stdout;
  const locate = opts.locate ?? (() => readAgentApi());
  const launch = opts.launch ?? startHeadless;
  /** Which server runs each session: the app may open later and take over agent-api.json. */
  const owners = new Map<string, AgentApiInfo>();
  const pollMs = opts.pollMs ?? 3000;
  let client = "agent";
  let clientRoots = false;
  /** Requests this server sends to the client (roots/list), by id. */
  const asked = new Map<string, (v: Rpc & { result?: unknown }) => void>();
  let askedSeq = 0;
  const askClient = (method: string): Promise<unknown> =>
    new Promise((resolve) => {
      const id = `consilium-${++askedSeq}`;
      const timer = setTimeout(() => (asked.delete(id), resolve(undefined)), 2000);
      asked.set(id, (m) => (clearTimeout(timer), asked.delete(id), resolve(m.result)));
      send({ jsonrpc: "2.0", id, method });
    });

  /** Where the agent works: its MCP roots if it shares them, else the folder it started us in. */
  async function workingFolder(): Promise<string | undefined> {
    if (clientRoots) {
      const r = (await askClient("roots/list")) as { roots?: { uri?: string }[] } | undefined;
      const uri = r?.roots?.find((x) => x.uri?.startsWith("file:"))?.uri;
      if (uri) {
        try {
          return fileURLToPath(uri);
        } catch {
          // Not a local path: fall through.
        }
      }
    }
    const here = opts.cwd ?? process.cwd();
    return here && here !== path.parse(here).root ? here : undefined;
  }

  const send = (msg: Json) => output.write(JSON.stringify(msg) + "\n");

  async function server(): Promise<AgentApiInfo> {
    let info = await locate();
    if (info) return info;
    if (!(await launch())) throw new ToolError("Consilium is not running and could not be started. Ask the person to open the Consilium app (or run `consilium serve --headless`).");
    const until = Date.now() + 45_000;
    while (!info && Date.now() < until) {
      await sleep(300);
      info = await locate();
    }
    if (!info) throw new ToolError(`Consilium was started in the background but did not get ready in 45 seconds; see ${path.join(path.dirname(AGENT_API_FILE), "headless.log")}.`);
    return info;
  }

  async function api(method: "GET" | "POST", pathname: string, body?: unknown, owner?: AgentApiInfo): Promise<unknown> {
    const info = owner ?? (await server());
    let res: Response;
    try {
      res = await fetch(info.origin + pathname, {
        method,
        headers: { Authorization: `Bearer ${info.token}`, "x-consilium": "1", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (e) {
      throw new ToolError(`Cannot reach Consilium at ${info.origin}: ${e instanceof Error ? e.message : String(e)}. Is the app still open?`);
    }
    const data = (await res.json().catch(() => ({}))) as Json;
    if (!res.ok) throw new ToolError(typeof data.error === "string" ? data.error : `Consilium answered ${res.status}`);
    return data;
  }

  const status = (id: string) => api("GET", `/api/agent/sessions/${encodeURIComponent(id)}`, undefined, owners.get(id)) as Promise<AgentStatus>;

  async function wait(id: string, timeoutS: number, progress?: string | number): Promise<AgentStatus> {
    const until = Date.now() + timeoutS * 1000;
    let s = await status(id);
    let tick = 0;
    while (LIVE.has(s.status) && Date.now() < until) {
      if (progress !== undefined) send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: progress, progress: ++tick, message: statusLine(s) } });
      await sleep(Math.min(pollMs, Math.max(0, until - Date.now())));
      s = await status(id);
    }
    return s;
  }

  async function callTool(name: string, args: unknown, progress?: string | number): Promise<Json> {
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) throw new ToolError(`unknown tool ${name}`);
    const parsed = tool.schema.safeParse(args ?? {});
    if (!parsed.success) throw new ToolError(z.prettifyError(parsed.error));
    const a = parsed.data as Json;
    switch (name) {
      case "consilium_options": {
        const o = await api("GET", "/api/agent/options");
        return result(JSON.stringify(o, null, 2), o as Json);
      }
      case "consilium_create_space": {
        const r = (await api("POST", "/api/agent/spaces", a)) as { created: boolean; space: { id: string; name: string; path: string } };
        return result(`${r.created ? "Created space" : "Already a space"} «${r.space.name}» (${r.space.path}), id ${r.space.id}. Consiliums started from this folder now go there.`, r as unknown as Json);
      }
      case "consilium_start": {
        const info = await server();
        const cwd = (a.cwd as string | undefined) ?? (await workingFolder());
        const s = (await api("POST", "/api/agent/sessions", { ...a, client, ...(cwd ? { cwd } : {}), ...(opts.demo ? { demo: true } : {}) }, info)) as AgentStatus;
        owners.set(s.id, info);
        return result(`${statusLine(s)}\nSession id: ${s.id}\nOpen in the app: ${s.link}\nNow call consilium_wait with this id.`, s as unknown as Json);
      }
      case "consilium_wait": {
        const s = await wait(a.id as string, (a.timeout_seconds as number | undefined) ?? 240, progress);
        return describe(s);
      }
      case "consilium_status":
        return describe(await status(a.id as string));
      case "consilium_stop": {
        const r = await api("POST", `/api/agent/sessions/${encodeURIComponent(a.id as string)}/stop`, { mode: (a.mode as string | undefined) ?? "summarize" }, owners.get(a.id as string));
        return result(a.mode === "cancel" ? "Stopping without a report." : "Stopping; the moderator is writing the report from what is there. Call consilium_wait for it.", r as Json);
      }
      case "consilium_ask": {
        const id = a.id as string;
        const asked = (await api("POST", `/api/agent/sessions/${encodeURIComponent(id)}/ask`, { seat: a.to, question: a.question }, owners.get(id))) as { id: string; seat: string };
        const until = Date.now() + ((a.timeout_seconds as number | undefined) ?? 240) * 1000;
        for (let tick = 1; ; tick++) {
          const s = await status(id);
          const f = s.followUps?.find((x) => x.id === asked.id);
          const who = s.participants?.find((p) => p.seat === asked.seat)?.role ?? asked.seat;
          if (f?.status === "answered") return result(`${who} answers:\n\n${f.answer}`, f as unknown as Json);
          if (f?.status === "failed") throw new ToolError(`${who} did not answer: ${f.error}`);
          if (Date.now() >= until) return result(`${who} is still answering. Call consilium_status with this session id in a while to read the answer.`, { id: asked.id, seat: asked.seat, status: "answering" });
          if (progress !== undefined) send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: progress, progress: tick, message: `${who} is answering.` } });
          await sleep(Math.min(pollMs, Math.max(0, until - Date.now())));
        }
      }
      case "consilium_note": {
        const to = (a.to as string | undefined) ?? "all";
        const r = await api("POST", `/api/agent/sessions/${encodeURIComponent(a.id as string)}/notes`, { text: a.text, to }, owners.get(a.id as string));
        return result(
          to === "moderator"
            ? "Queued for the moderator: it reads the note when it writes the report."
            : "Queued for all participants: it goes out before the next critique round (if none is left, the moderator gets it for the report).",
          r as Json,
        );
      }
    }
    throw new ToolError(`unknown tool ${name}`);
  }

  async function handle(msg: Rpc): Promise<void> {
    const { id, method, params } = msg;
    const isRequest = id !== undefined && id !== null;
    try {
      if (method === "initialize") {
        const asked = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
        const info = params?.clientInfo as { name?: string; title?: string } | undefined;
        if (info?.title || info?.name) client = clientLabel(info.title ?? info.name ?? "");
        clientRoots = !!(params?.capabilities as { roots?: unknown } | undefined)?.roots;
        send({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER_INFO,
            instructions: INSTRUCTIONS,
          },
        });
        return;
      }
      if (method === "ping") return void send({ jsonrpc: "2.0", id, result: {} });
      if (method === "tools/list") {
        send({
          jsonrpc: "2.0",
          id,
          result: {
            tools: TOOLS.map((t) => ({
              name: t.name,
              title: t.title,
              description: t.description,
              inputSchema: z.toJSONSchema(t.schema, { io: "input" }),
              annotations: { readOnlyHint: t.readOnly, openWorldHint: false },
            })),
          },
        });
        return;
      }
      if (method === "tools/call") {
        const meta = params?._meta as { progressToken?: string | number } | undefined;
        try {
          send({ jsonrpc: "2.0", id, result: await callTool(String(params?.name ?? ""), params?.arguments, meta?.progressToken) });
        } catch (e) {
          if (!(e instanceof ToolError)) throw e;
          send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: e.message }], isError: true } });
        }
        return;
      }
      if (!isRequest) return; // notifications: initialized, cancelled...
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
    } catch (e) {
      if (isRequest) send({ jsonrpc: "2.0", id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } });
    }
  }

  return new Promise((resolve) => {
    const rl = createInterface({ input });
    const pending = new Set<Promise<void>>();
    rl.on("line", (line) => {
      if (!line.trim()) return;
      let msg: Rpc;
      try {
        msg = JSON.parse(line) as Rpc;
      } catch {
        send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
        return;
      }
      // A reply to our own request (roots/list), not a call.
      if (msg.method === undefined && typeof msg.id === "string" && asked.has(msg.id)) return asked.get(msg.id)!(msg);
      const p = handle(msg).finally(() => pending.delete(p));
      pending.add(p);
    });
    rl.on("close", () => void Promise.allSettled([...pending]).then(() => resolve()));
  });
}

function result(text: string, structured: Json): Json {
  return { content: [{ type: "text", text }], structuredContent: structured };
}

function describe(s: AgentStatus): Json {
  const lines = [statusLine(s), `Session id: ${s.id}`, `Report link (opens in the Consilium app): ${s.link}`];
  if (s.reportFile) lines.push(`Report file: ${s.reportFile}`);
  if (LIVE.has(s.status)) lines.push("Still going: call consilium_wait again.");
  if (s.status === "interrupted") lines.push("Nothing is running now. The finished rounds are saved: ask the person to open the link and press Continue in the Consilium app, then call consilium_wait with this id again. A new consilium would spend the limits a second time.");
  if (s.participants?.length) lines.push(`You can ask with consilium_ask: ${s.participants.map((p) => (p.seat === p.role ? p.seat : `${p.seat} (${p.role})`)).join(", ")}`);
  if (s.report) lines.push("", "--- Report ---", s.report);
  if (s.followUps?.length)
    lines.push("", "--- Questions after the report ---", ...s.followUps.map((f) => `To ${f.seat}: ${f.question}\n${f.status === "answered" ? f.answer : f.status === "failed" ? `(no answer: ${f.error})` : "(still answering)"}\n`));
  return result(lines.join("\n"), s as unknown as Json);
}

function statusLine(s: AgentStatus): string {
  const what = s.title ? `«${s.title}»` : "Consilium";
  switch (s.status) {
    case "preparing":
      return `${what}: librarians are picking project context.`;
    case "review":
      return `${what}: waiting for ${s.waitingFor ?? "the person to approve the context in the app"}. Tell the person.`;
    case "running":
      return `${what}: the agents are discussing.`;
    case "done":
      return `${what}: done.`;
    case "stopped":
      return `${what}: stopped${s.report ? ", with a report from what was there" : ", no report"}.`;
    case "interrupted":
      return `${what}: interrupted before the report${s.error ? `: ${s.error}` : ""}.`;
    case "failed":
      return `${what}: failed${s.error ? `: ${s.error}` : ""}.`;
  }
}

/** "claude-code" -> "Claude Code". */
function clientLabel(name: string): string {
  const n = name.trim().slice(0, 60);
  return /[A-Z\s]/.test(n) ? n : n.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * No app and no server: start `consilium serve --headless` as its own process (detached, so a
 * consilium outlives the agent's session). It uses the app's sessions folder, so the app shows
 * the results later, and quits after 10 idle minutes. Inside the app bundle this runs on the
 * app's Electron in Node mode, like the bridge itself (ELECTRON_RUN_AS_NODE stays set).
 */
function startHeadless(): Promise<boolean> {
  if (process.env.CONSILIUM_NO_LAUNCH) return Promise.resolve(false);
  const cli = fileURLToPath(new URL("../cli/index.js", import.meta.url));
  try {
    mkdirSync(path.dirname(AGENT_API_FILE), { recursive: true });
    const logFile = path.join(path.dirname(AGENT_API_FILE), "headless.log");
    const log = openSync(logFile, "a", 0o600);
    chmodSync(logFile, 0o600);
    const child = spawn(process.execPath, [cli, "serve", "--headless"], { detached: true, stdio: ["ignore", log, log], env: process.env });
    child.unref();
    return Promise.resolve(child.pid !== undefined);
  } catch {
    return Promise.resolve(false);
  }
}
