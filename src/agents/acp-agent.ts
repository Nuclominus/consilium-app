import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";
import { Readable, Writable } from "node:stream";
import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type ActiveSession,
  type ClientApp,
  type ClientConnection,
  type InitializeResponse,
  type NewSessionResponse,
  type SessionUpdate,
  type StopReason,
} from "@agentclientprotocol/sdk";
import { attachmentBlocks, type Attachment } from "../materials/attachments.js";
import type { ConsiliumAgent, SendOptions } from "./agent.js";
import { decidePermission, isInsideAny } from "./permission-policy.js";
import { appVersion } from "../version.js";

export interface AcpLaunch {
  command: string;
  args: string[];
  env?: Record<string, string | undefined>;
}

export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "thought"; text: string }
  | {
      type: "tool_call";
      id: string;
      title: string;
      kind: string;
      status: string;
      /** The agent's own tool name, where it tells it (Claude: "Agent", "Task", "WebSearch"…). */
      tool?: string;
      /** The subagent call this one ran under (Claude research helpers). */
      parent?: string;
      /** When the update arrived (ms since epoch): research steps get their timing from it. */
      at?: number;
    }
  | { type: "permission"; title: string; kind: string; allowed: boolean; reason: string }
  | { type: "fs_read"; path: string; allowed: boolean }
  | { type: "other"; update: string; data?: unknown };

export type AgentErrorKind = "spawn" | "protocol" | "timeout" | "auth" | "rate_limit" | "cancelled" | "unknown";

/**
 * Tokens one turn used, as the agent reported them in the prompt response (ACP `usage`).
 * `input` excludes the cache counters; `thought` is reasoning output where the agent breaks it out.
 */
export interface TurnTokens {
  input: number;
  output: number;
  cachedRead: number;
  cachedWrite: number;
  thought?: number;
}

/**
 * Reads the tokens of a prompt response defensively; null when the agent sent none.
 * `usage` covers the agent's main loop. Claude and Codex also send `_meta.quota.model_usage`,
 * which adds background calls and subagents (Deep Research) per model: summed when present.
 */
export function turnTokens(response: unknown): TurnTokens | null {
  if (!response || typeof response !== "object") return null;
  const r = response as { usage?: unknown; _meta?: { quota?: { model_usage?: { token_count?: unknown }[] } } | null };
  const num = (u: Record<string, unknown>, ...keys: string[]) => {
    for (const k of keys) if (typeof u[k] === "number" && Number.isFinite(u[k]) && (u[k] as number) >= 0) return u[k] as number;
    return 0;
  };
  const read = (raw: unknown): TurnTokens | null => {
    if (!raw || typeof raw !== "object") return null;
    const u = raw as Record<string, unknown>;
    const t: TurnTokens = {
      input: num(u, "inputTokens"),
      output: num(u, "outputTokens"),
      cachedRead: num(u, "cachedReadTokens", "cachedInputTokens"),
      cachedWrite: num(u, "cachedWriteTokens", "cacheWriteInputTokens"),
    };
    const thought = num(u, "thoughtTokens", "reasoningOutputTokens");
    if (thought) t.thought = thought;
    return t;
  };
  const perModel = Array.isArray(r._meta?.quota?.model_usage) ? r._meta!.quota!.model_usage!.map((m) => read(m?.token_count)).filter((t): t is TurnTokens => !!t) : [];
  const parts = perModel.length ? perModel : [read(r.usage)].filter((t): t is TurnTokens => !!t);
  if (!parts.length) return null;
  const sum = addTokens(...parts);
  return sum.input + sum.output + sum.cachedRead + sum.cachedWrite > 0 ? sum : null;
}

export function addTokens(...list: TurnTokens[]): TurnTokens {
  const out: TurnTokens = { input: 0, output: 0, cachedRead: 0, cachedWrite: 0 };
  for (const t of list) {
    out.input += t.input;
    out.output += t.output;
    out.cachedRead += t.cachedRead;
    out.cachedWrite += t.cachedWrite;
    if (t.thought) out.thought = (out.thought ?? 0) + t.thought;
  }
  return out;
}

export interface AgentTurnResult {
  ok: boolean;
  text: string;
  stopReason?: StopReason;
  error?: { kind: AgentErrorKind; message: string };
  events: AgentEvent[];
  durationMs: number;
  /** Materials sent with the prompt as images or documents (paths relative to the workdir). */
  attached?: string[];
  /** Tokens the turn used, when the agent reported them. */
  tokens?: TurnTokens;
}

export interface AcpAgentOptions {
  /** Display name used in diagnostics. */
  name: string;
  /** Working directory of the ACP session (absolute). */
  workdir: string;
  /** Directories the agent may read through the client (absolute). Defaults to [workdir]. */
  readRoots?: string[];
  /** How to start the agent process. */
  launch?: AcpLaunch;
  /** Agent-specific `_meta` for `session/new` (e.g. claude-agent-acp SDK options). */
  sessionMeta?: Record<string, unknown>;
  /**
   * Session mode the agent must report after `session/new` (e.g. a locked-down Codex
   * permission profile). If it reports another mode, `start()` fails instead of running
   * with weaker restrictions.
   */
  requiredModeId?: string;
  /**
   * Model to switch the session to after `session/new`, through the agent's ACP "model"
   * config option. Unknown models fail `start()` with the list the agent offers.
   */
  model?: string;
  /** The model was already given at launch (Claude `_meta`): a name the selector does not list is not an error. */
  modelSetAtLaunch?: boolean;
  /** The agent reads an embedded PDF blob as a document (claude-agent-acp); others get PDFs as paths only. */
  pdfBlocks?: boolean;
  /**
   * Standing instructions for the whole session (the participant's role). Sent as an ACP
   * `systemPrompt` in `append` mode when the agent advertises `sessionCapabilities.systemPrompt`;
   * otherwise left out, and the role reaches the agent only through the turn prompts.
   */
  systemPrompt?: string;
  /** Continue this ACP session (from an earlier process) with `session/resume`, when the agent supports it. */
  resumeSessionId?: string;
  /** How long a cancelled turn may take to end before it is given up; shorter in tests. */
  cancelGraceMs?: number;
  /** Alternative to `launch`, used by tests: connect the client app to an in-process agent. */
  connect?: (app: ClientApp) => ClientConnection;
}

type SessionMessage = { kind: "msg"; m: Awaited<ReturnType<ActiveSession["nextUpdate"]>> } | { kind: "failed"; err: unknown };

/** An agent that ignored the cancellation gets this long to end the old turn before a retry fails. */
const UNFINISHED_WAIT_MS = 60_000;

/**
 * One ACP agent process with one session, kept alive for the whole consilium.
 *
 * The client advertises read-only file access (limited to `readRoots`) and no terminal.
 * Permission requests go through `decidePermission`: read/search/fetch/think only.
 */
export class AcpAgent implements ConsiliumAgent {
  readonly transport = "acp" as const;
  private readonly opts: AcpAgentOptions;
  private readonly readRoots: string[];
  private child?: ChildProcess;
  private connection?: ClientConnection;
  private session?: ActiveSession;
  private stderrTail = "";
  /** The part of it written since the current prompt went out. */
  private turnStderr = "";
  private childClosed = false;
  /** The read of the session's next message; one that outlives its turn is picked up by the next. */
  private reading: Promise<SessionMessage> | null = null;
  /** A turn was given up before the agent ended it: its late messages are still to come. */
  private unfinished = false;
  private currentEvents: AgentEvent[] | null = null;
  private currentOnEvent: ((e: AgentEvent) => void) | null = null;
  initializeResponse?: InitializeResponse;
  /** The session was created with `systemPrompt`: the agent keeps the role as a system instruction. */
  systemPromptApplied = false;

  get name(): string {
    return this.opts.name;
  }

  private reportedModel: string | undefined;

  constructor(opts: AcpAgentOptions) {
    this.opts = opts;
    this.readRoots = opts.readRoots ?? [opts.workdir];
  }

  get stderr(): string {
    return this.stderrTail;
  }

  /** Spawns the agent, runs `initialize` and `session/new`. */
  async start(timeoutMs = 60_000): Promise<InitializeResponse> {
    try {
      return await this.open(timeoutMs);
    } catch (err) {
      const why = await this.exitReason();
      if (why && err instanceof Error) err.message = `${err.message} (${why})`;
      throw err;
    }
  }

  /** How the process ended and the end of its stderr, when it died by itself. */
  private async exitReason(): Promise<string | null> {
    const child = this.child;
    if (!child?.pid) return null;
    if (!this.childClosed) await Promise.race([once(child, "close"), new Promise((r) => setTimeout(r, 1000))]);
    if (child.exitCode === null && child.signalCode === null) return null;
    const stderr = this.stderrTail.trim().replace(/\s*\n\s*/g, " ").slice(-400);
    return `${child.signalCode ? `killed by ${child.signalCode}` : `exit code ${child.exitCode}`}${stderr ? `: ${stderr}` : ""}`;
  }

  private async open(timeoutMs: number): Promise<InitializeResponse> {
    const app = this.buildClientApp();
    this.connection = this.opts.connect ? this.opts.connect(app) : await this.spawnAndConnect(app);

    const init = await withTimeout(
      this.connection.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: false }, terminal: false },
        clientInfo: { name: "consilium", version: appVersion() },
      }),
      timeoutMs,
      `${this.opts.name}: initialize timed out`,
    );
    this.initializeResponse = init;

    const instructions = this.opts.systemPrompt?.trim();
    const systemPrompt = instructions && init.agentCapabilities?.sessionCapabilities?.systemPrompt ? { mode: "append", content: [{ type: "text" as const, text: instructions }] } : undefined;
    const resumed = this.opts.resumeSessionId && init.agentCapabilities?.sessionCapabilities?.resume ? await this.resumeSession(this.opts.resumeSessionId, timeoutMs) : null;
    this.session = resumed ?? await withTimeout(
      this.connection.agent
        .buildSession({
          cwd: this.opts.workdir,
          mcpServers: [],
          ...(systemPrompt ? { systemPrompt } : {}),
          ...(this.opts.sessionMeta ? { _meta: this.opts.sessionMeta } : {}),
        })
        .start(),
      timeoutMs,
      `${this.opts.name}: session/new timed out`,
    );
    // A resumed session keeps the system prompt it was created with.
    this.systemPromptApplied = !!systemPrompt || (!!resumed && !!instructions && !!init.agentCapabilities?.sessionCapabilities?.systemPrompt);
    const required = this.opts.requiredModeId;
    if (required) {
      const mode = currentModeId(this.session.newSessionResponse);
      if (mode !== required) {
        throw new Error(`${this.opts.name}: agent started in mode "${mode ?? "unknown"}", expected "${required}"; refusing to run`);
      }
    }
    if (this.opts.model) await this.applyModel(this.opts.model, timeoutMs);
    return init;
  }

  /** The ACP session id, to resume this session from another process later. */
  get sessionId(): string | undefined {
    return this.session?.sessionId;
  }

  /** `start()` continued the session given in `resumeSessionId` instead of opening a new one. */
  resumed = false;
  /** Why resuming failed, when `start()` fell back to a new session. */
  resumeError?: string;

  /**
   * `session/resume` of a session another process created. The agent keeps its history; no
   * replay is sent. Returns null (and a new session is opened) when the agent refuses.
   */
  private async resumeSession(sessionId: string, timeoutMs: number): Promise<ActiveSession | null> {
    const agent = this.connection!.agent;
    try {
      const res = await withTimeout(
        agent.request(methods.agent.session.resume, {
          sessionId,
          cwd: this.opts.workdir,
          mcpServers: [],
          ...(this.opts.sessionMeta ? { _meta: this.opts.sessionMeta } : {}),
        }),
        timeoutMs,
        `${this.opts.name}: session/resume timed out`,
      );
      // The SDK routes updates only for sessions it attached; a resume response carries what a
      // session/new response does except the id.
      const attach = (agent as unknown as { attachSession(r: NewSessionResponse): ActiveSession }).attachSession.bind(agent);
      this.resumed = true;
      return attach({ ...res, sessionId });
    } catch (e) {
      this.resumeError = e instanceof Error ? e.message : String(e);
      return null;
    }
  }

  /** Models the agent offers for this session, from its ACP config options. */
  get models(): ModelChoices | null {
    return this.session ? modelChoices(this.session.newSessionResponse) : null;
  }

  get model(): string | undefined {
    if (this.reportedModel) return this.reportedModel;
    const current = this.opts.model ?? this.models?.current;
    // Claude's "default" names no model; the real one comes with the first answer.
    return current === "default" ? undefined : current;
  }

  private async applyModel(model: string, timeoutMs: number): Promise<void> {
    const choices = this.models;
    if (!choices) return; // No ACP model selector: the provider applies the model at launch (Claude _meta, Codex config).
    if (choices.current === model) return;
    if (!choices.models.some((m) => m.id === model)) {
      if (this.opts.modelSetAtLaunch) return;
      throw new Error(`${this.opts.name}: model "${model}" is not available; the agent offers: ${choices.models.map((m) => m.id).join(", ")}`);
    }
    await withTimeout(
      this.connection!.agent.request(methods.agent.session.setConfigOption, { sessionId: this.session!.sessionId, configId: choices.configId, value: model }),
      timeoutMs,
      `${this.opts.name}: switching to model "${model}" timed out`,
    );
  }

  /** The session's next message, or the error that ended its turn, in the order they came; null when `deadline` comes first. */
  private async nextMessage(session: ActiveSession, deadline: Promise<null>): Promise<SessionMessage | null> {
    this.reading ??= session.nextUpdate().then(
      (m) => ({ kind: "msg" as const, m }),
      (err: unknown) => ({ kind: "failed" as const, err }),
    );
    const next = await Promise.race([this.reading, deadline]);
    if (next) this.reading = null;
    return next;
  }

  /**
   * ACP updates do not say which prompt they answer, so a given-up turn has to end before the
   * next prompt goes out. Drops its late messages; false if it is still running after the wait.
   */
  private async endUnfinished(session: ActiveSession, waitMs: number): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), waitMs)));
    try {
      while (this.unfinished) {
        const next = await this.nextMessage(session, deadline);
        if (!next) return false;
        if (next.kind === "failed" || next.m.kind === "stop") this.unfinished = false;
      }
      return true;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Sends one prompt turn and collects the streamed answer. */
  async send(prompt: string, opts: SendOptions = {}): Promise<AgentTurnResult> {
    const session = this.session;
    const connection = this.connection;
    if (!session || !connection) throw new Error(`${this.opts.name}: not started`);

    const started = Date.now();
    const events: AgentEvent[] = [];
    const timeoutMs = opts.timeoutMs ?? 300_000;
    if (this.unfinished && !(await this.endUnfinished(session, Math.min(timeoutMs, UNFINISHED_WAIT_MS)))) {
      return this.finish(false, "", events, started, undefined, { kind: "timeout", message: "the agent is still busy with the turn that timed out" });
    }
    this.turnStderr = "";
    this.currentEvents = events;
    this.currentOnEvent = opts.onEvent ?? null;
    let text = "";
    let timedOut = false;

    const cancelTimer = setTimeout(() => {
      timedOut = true;
      void connection.agent.notify(methods.agent.session.cancel, { sessionId: session.sessionId }).catch(() => {});
    }, timeoutMs);

    const { blocks, attached } = await this.attachments(opts.attachments);
    // The outcome, an error included, also comes as the session's last message of the turn.
    session.prompt(blocks.length ? [{ type: "text", text: prompt }, ...blocks] : prompt).catch(() => {});
    const hardDeadline = new Promise<null>((resolve) => {
      const t = setTimeout(() => resolve(null), timeoutMs + (this.opts.cancelGraceMs ?? 15_000));
      t.unref?.();
    });

    try {
      for (;;) {
        const next = await this.nextMessage(session, hardDeadline);
        if (!next) {
          this.unfinished = true;
          return this.finish(false, text, events, started, undefined, { kind: "timeout", message: `no response within ${timeoutMs} ms` });
        }
        if (next.kind === "failed") {
          return this.finish(false, text, events, started, undefined, classifyError(next.err, this.turnStderr));
        }
        const msg = next.m;
        if (msg.kind === "stop") {
          if (timedOut) {
            return this.finish(false, text, events, started, msg.stopReason, { kind: "timeout", message: `cancelled after ${timeoutMs} ms` });
          }
          const result = this.finish(true, text, events, started, msg.stopReason);
          const tokens = turnTokens(msg.response);
          return { ...result, ...(attached.length ? { attached } : {}), ...(tokens ? { tokens } : {}) };
        }
        const ev = toEvent(msg.update);
        if (ev) {
          if (ev.type === "text") text += ev.text;
          this.reportedModel = reportedModel([ev]) ?? this.reportedModel;
          this.emit(ev);
        }
      }
    } finally {
      clearTimeout(cancelTimer);
      this.currentEvents = null;
      this.currentOnEvent = null;
    }
  }

  /** Content blocks for the attachments this agent accepts, by its `promptCapabilities`. */
  private async attachments(list: Attachment[] | undefined): ReturnType<typeof attachmentBlocks> {
    if (!list?.length) return { blocks: [], attached: [] };
    const caps = this.initializeResponse?.agentCapabilities?.promptCapabilities;
    return attachmentBlocks(list, { image: caps?.image === true, embeddedContext: caps?.embeddedContext === true, pdf: this.opts.pdfBlocks === true });
  }

  async close(): Promise<void> {
    this.session?.dispose();
    this.connection?.close();
    if (this.child && this.child.exitCode === null) {
      this.child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          this.child?.kill("SIGKILL");
          resolve();
        }, 3000);
        this.child?.once("exit", () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  }

  private finish(
    ok: boolean,
    text: string,
    events: AgentEvent[],
    started: number,
    stopReason?: StopReason,
    error?: AgentTurnResult["error"],
  ): AgentTurnResult {
    return { ok, text, stopReason, error, events, durationMs: Date.now() - started };
  }

  private emit(ev: AgentEvent): void {
    this.currentEvents?.push(ev);
    this.currentOnEvent?.(ev);
  }

  private buildClientApp(): ClientApp {
    return client({ name: "consilium" })
      .onRequest(methods.client.session.requestPermission, ({ params }) => {
        const decision = decidePermission(params.toolCall, params.options, this.readRoots);
        this.emit({
          type: "permission",
          title: params.toolCall.title ?? params.toolCall.toolCallId,
          kind: params.toolCall.kind ?? "unknown",
          allowed: decision.allow,
          reason: decision.reason,
        });
        return decision.optionId
          ? { outcome: { outcome: "selected", optionId: decision.optionId } }
          : { outcome: { outcome: "cancelled" } };
      })
      .onRequest(methods.client.fs.readTextFile, async ({ params }) => {
        const allowed = isInsideAny(params.path, this.readRoots);
        this.emit({ type: "fs_read", path: params.path, allowed });
        if (!allowed) throw RequestError.invalidParams({ path: params.path }, "path is outside the consilium workspace");
        const content = await readFile(params.path, "utf8");
        return { content: sliceLines(content, params.line ?? undefined, params.limit ?? undefined) };
      })
      .onRequest(methods.client.fs.writeTextFile, ({ params }) => {
        this.emit({ type: "permission", title: `write ${params.path}`, kind: "edit", allowed: false, reason: "writes are disabled" });
        throw RequestError.invalidRequest({ path: params.path }, "writes are disabled in consilium");
      });
  }

  private async spawnAndConnect(app: ClientApp): Promise<ClientConnection> {
    const launch = this.opts.launch;
    if (!launch) throw new Error(`${this.opts.name}: neither launch nor connect given`);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries({ ...process.env, ...launch.env })) if (v !== undefined) env[k] = v;
    const child = spawn(launch.command, launch.args, {
      cwd: this.opts.workdir,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    child.once("close", () => (this.childClosed = true));
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      this.stderrTail = (this.stderrTail + text).slice(-8000);
      this.turnStderr = (this.turnStderr + text).slice(-8000);
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", (err) => reject(Object.assign(err, { consiliumKind: "spawn" })));
    });
    if (!child.stdin || !child.stdout) throw new Error(`${this.opts.name}: no stdio`);
    const stream = ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    );
    return app.connect(stream);
  }
}

/** The tool name and the parent subagent call, from claude-agent-acp's `_meta.claudeCode`; other agents send neither. */
function toolMeta(update: SessionUpdate): { tool?: string; parent?: string } {
  const meta = (update as { _meta?: { claudeCode?: { toolName?: unknown; parentToolUseId?: unknown } } })._meta?.claudeCode;
  return {
    ...(typeof meta?.toolName === "string" ? { tool: meta.toolName } : {}),
    ...(typeof meta?.parentToolUseId === "string" ? { parent: meta.parentToolUseId } : {}),
  };
}

function toEvent(update: SessionUpdate): AgentEvent | null {
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
      return update.content.type === "text" ? { type: "text", text: update.content.text } : null;
    case "agent_thought_chunk":
      return update.content.type === "text" ? { type: "thought", text: update.content.text } : null;
    case "tool_call":
      return { type: "tool_call", id: update.toolCallId, title: update.title, kind: update.kind ?? "other", status: update.status ?? "pending", ...toolMeta(update), at: Date.now() };
    case "tool_call_update":
      return { type: "tool_call", id: update.toolCallId, title: update.title ?? "", kind: update.kind ?? "other", status: update.status ?? "", ...toolMeta(update), at: Date.now() };
    case "usage_update":
    case "session_info_update":
    case "current_mode_update":
    case "config_option_update": {
      // Kept with their payload: they show the real model and context usage.
      const { sessionUpdate, ...data } = update as { sessionUpdate: string } & Record<string, unknown>;
      return { type: "other", update: sessionUpdate, data };
    }
    default:
      return { type: "other", update: update.sessionUpdate };
  }
}

/** The last model the agent named in its usage updates (Claude does), from live or saved events. */
export function reportedModel(events: AgentEvent[]): string | undefined {
  for (const e of [...events].reverse()) {
    if (e.type !== "other") continue;
    const model = (e.data as { _meta?: Record<string, unknown> } | undefined)?._meta?.["_claude/model"];
    if (typeof model === "string" && model) return model;
  }
  return undefined;
}

function sliceLines(content: string, line?: number, limit?: number): string {
  if (line === undefined && limit === undefined) return content;
  const lines = content.split("\n");
  const start = Math.max(0, (line ?? 1) - 1);
  const end = limit === undefined ? lines.length : start + limit;
  return lines.slice(start, end).join("\n");
}

/** A number that is an HTTP status, not a line of a stack trace, a part of a longer number or an amount. */
const status = (codes: string) => `(?<![\\w.])(?<!\\.\\w{1,5}:)(${codes})(?![\\w]|[.:]\\d|\\s*(ms|s|sec|seconds|tokens|bytes|[kmg]b|lines?)\\b)`;
const RATE_LIMIT = new RegExp(`rate.?limit|quota|usage limit|overloaded|${status("429")}`);
const AUTH = new RegExp(
  `(?<![a-z0-9])(o?auth|authenticat(e|ed|ion)|authori[sz](ed|ation)|unauthenticated|unauthori[sz]ed|login|logged (in|out)|(please|to) log in|sign(ed)?[ _-]?(in|out)|licen[sc]e|forbidden)(?![a-z0-9])|${status("401|403")}`,
);
const TEMPORARY = new RegExp(`econnreset|econnrefused|etimedout|enotfound|eai_again|epipe|fetch failed|socket hang up|network error|timed? ?out|temporar(y|ily)|unavailable|bad gateway|${status("408|500|502|503|504|529")}`);

function kindOf(text: string): AgentErrorKind | null {
  // "AuthRequiredError" is three words.
  const words = text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return RATE_LIMIT.test(words) ? "rate_limit" : AUTH.test(words) ? "auth" : null;
}

/** The error itself decides; stderr, with its unrelated noise, only when the error does not say what happened. */
export function classifyError(err: unknown, stderr = ""): { kind: AgentErrorKind; message: string } {
  const data = (err as { data?: unknown })?.data;
  const base = err instanceof Error ? err.message : JSON.stringify(err);
  const message = data === undefined ? base : `${base}: ${typeof data === "string" ? data : JSON.stringify(data)}`;
  if ((err as { consiliumKind?: string })?.consiliumKind === "spawn") return { kind: "spawn", message };
  const kind = kindOf(message) ?? (TEMPORARY.test(message.toLowerCase()) ? null : kindOf(stderr));
  if (kind) return { kind, message };
  if (err instanceof RequestError) return { kind: "protocol", message };
  return { kind: "unknown", message };
}

async function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error(message), { consiliumKind: "timeout" })), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Current session mode from `session/new`: the `modes` state, or a `mode` config option. */
export function currentModeId(res: { modes?: { currentModeId?: string } | null; configOptions?: unknown }): string | undefined {
  if (res.modes?.currentModeId) return res.modes.currentModeId;
  if (Array.isArray(res.configOptions)) {
    const opt = res.configOptions.find((o: unknown) => (o as { id?: string })?.id === "mode") as { currentValue?: unknown } | undefined;
    if (typeof opt?.currentValue === "string") return opt.currentValue;
  }
  return undefined;
}

export interface ModelChoice {
  id: string;
  name: string;
  description?: string;
}

export interface ModelChoices {
  /** ACP config option that selects the model. */
  configId: string;
  current: string;
  models: ModelChoice[];
}

/** The agent's model selector from a `session/new` response: a select option with category "model". */
export function modelChoices(res: { configOptions?: unknown }): ModelChoices | null {
  if (!Array.isArray(res.configOptions)) return null;
  const opt = res.configOptions.find((o: unknown) => {
    const x = o as { type?: string; category?: string | null };
    return x?.type === "select" && x.category === "model";
  }) as { id: string; currentValue: string; options: unknown[] } | undefined;
  if (!opt || !Array.isArray(opt.options)) return null;
  const flat = opt.options.flatMap((o: unknown) => {
    const g = o as { options?: unknown[] };
    return Array.isArray(g.options) ? g.options : [o];
  }) as { value: string; name?: string; description?: string | null }[];
  const models = flat
    .filter((o) => typeof o?.value === "string")
    .map((o) => ({ id: o.value, name: o.name || o.value, ...(o.description ? { description: o.description } : {}) }));
  return models.length ? { configId: opt.id, current: opt.currentValue, models } : null;
}
