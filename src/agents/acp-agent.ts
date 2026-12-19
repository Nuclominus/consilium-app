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
  type SessionUpdate,
  type StopReason,
} from "@agentclientprotocol/sdk";
import type { ConsiliumAgent } from "./agent.js";
import { decidePermission, isInsideAny } from "./permission-policy.js";

export interface AcpLaunch {
  command: string;
  args: string[];
  env?: Record<string, string | undefined>;
}

export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "thought"; text: string }
  | { type: "tool_call"; id: string; title: string; kind: string; status: string }
  | { type: "permission"; title: string; kind: string; allowed: boolean; reason: string }
  | { type: "fs_read"; path: string; allowed: boolean }
  | { type: "other"; update: string; data?: unknown };

export type AgentErrorKind = "spawn" | "protocol" | "timeout" | "auth" | "rate_limit" | "cancelled" | "unknown";

export interface AgentTurnResult {
  ok: boolean;
  text: string;
  stopReason?: StopReason;
  error?: { kind: AgentErrorKind; message: string };
  events: AgentEvent[];
  durationMs: number;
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
  /** Alternative to `launch`, used by tests: connect the client app to an in-process agent. */
  connect?: (app: ClientApp) => ClientConnection;
}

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
  private currentEvents: AgentEvent[] | null = null;
  private currentOnEvent: ((e: AgentEvent) => void) | null = null;
  initializeResponse?: InitializeResponse;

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
    const app = this.buildClientApp();
    this.connection = this.opts.connect ? this.opts.connect(app) : await this.spawnAndConnect(app);

    const init = await withTimeout(
      this.connection.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: false }, terminal: false },
        clientInfo: { name: "consilium", version: "0.0.1" },
      }),
      timeoutMs,
      `${this.opts.name}: initialize timed out`,
    );
    this.initializeResponse = init;

    this.session = await withTimeout(
      this.connection.agent
        .buildSession({ cwd: this.opts.workdir, mcpServers: [], ...(this.opts.sessionMeta ? { _meta: this.opts.sessionMeta } : {}) })
        .start(),
      timeoutMs,
      `${this.opts.name}: session/new timed out`,
    );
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

  /** Sends one prompt turn and collects the streamed answer. */
  async send(prompt: string, opts: { timeoutMs?: number; onEvent?: (e: AgentEvent) => void } = {}): Promise<AgentTurnResult> {
    const session = this.session;
    const connection = this.connection;
    if (!session || !connection) throw new Error(`${this.opts.name}: not started`);

    const started = Date.now();
    const events: AgentEvent[] = [];
    this.currentEvents = events;
    this.currentOnEvent = opts.onEvent ?? null;
    let text = "";
    let timedOut = false;

    const timeoutMs = opts.timeoutMs ?? 300_000;
    const cancelTimer = setTimeout(() => {
      timedOut = true;
      void connection.agent.notify(methods.agent.session.cancel, { sessionId: session.sessionId }).catch(() => {});
    }, timeoutMs);

    const promptPromise = session.prompt(prompt);
    const promptFailed = promptPromise.then(
      () => new Promise<never>(() => {}),
      (err: unknown) => ({ kind: "failed" as const, err }),
    );
    const hardDeadline = new Promise<{ kind: "deadline" }>((resolve) => {
      const t = setTimeout(() => resolve({ kind: "deadline" }), timeoutMs + 15_000);
      t.unref?.();
    });

    try {
      for (;;) {
        const next = await Promise.race([
          session.nextUpdate().then((m) => ({ kind: "msg" as const, m })),
          promptFailed,
          hardDeadline,
        ]);
        if (next.kind === "failed") {
          return this.finish(false, text, events, started, undefined, classifyError(next.err, this.stderrTail));
        }
        if (next.kind === "deadline") {
          return this.finish(false, text, events, started, undefined, { kind: "timeout", message: `no response within ${timeoutMs} ms` });
        }
        const msg = next.m;
        if (msg.kind === "stop") {
          if (timedOut) {
            return this.finish(false, text, events, started, msg.stopReason, { kind: "timeout", message: `cancelled after ${timeoutMs} ms` });
          }
          return this.finish(true, text, events, started, msg.stopReason);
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
    child.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-8000);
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

function toEvent(update: SessionUpdate): AgentEvent | null {
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
      return update.content.type === "text" ? { type: "text", text: update.content.text } : null;
    case "agent_thought_chunk":
      return update.content.type === "text" ? { type: "thought", text: update.content.text } : null;
    case "tool_call":
      return { type: "tool_call", id: update.toolCallId, title: update.title, kind: update.kind ?? "other", status: update.status ?? "pending" };
    case "tool_call_update":
      return { type: "tool_call", id: update.toolCallId, title: update.title ?? "", kind: update.kind ?? "other", status: update.status ?? "" };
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

export function classifyError(err: unknown, stderr = ""): { kind: AgentErrorKind; message: string } {
  const data = (err as { data?: unknown })?.data;
  const base = err instanceof Error ? err.message : JSON.stringify(err);
  const message = data === undefined ? base : `${base}: ${typeof data === "string" ? data : JSON.stringify(data)}`;
  const haystack = `${message}\n${stderr}`.toLowerCase();
  if ((err as { consiliumKind?: string })?.consiliumKind === "spawn") return { kind: "spawn", message };
  if (/rate.?limit|429|quota|usage limit|overloaded/.test(haystack)) return { kind: "rate_limit", message };
  if (/auth|login|unauthori[sz]ed|401|403|license/.test(haystack)) return { kind: "auth", message };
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
