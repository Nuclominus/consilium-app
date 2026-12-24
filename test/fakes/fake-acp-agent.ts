import { agent, methods, PROTOCOL_VERSION, type AgentApp, type RequestPermissionResponse, type ToolKind } from "@agentclientprotocol/sdk";

export interface FakeScript {
  /** Text chunks streamed as the answer. */
  chunks: string[];
  /** Optional tool permission request made before answering. */
  permission?: { kind: ToolKind; title: string; locations?: string[] };
  /** Optional file the agent reads through the client. */
  readPath?: string;
  /** Never finish the turn (to test timeouts). */
  hang?: boolean;
  /** Ignore the cancellation and answer only this long after the prompt. */
  answerAfterMs?: number;
  /** Throw from session/prompt. */
  fail?: string;
  /** ACP `usage` returned with the prompt response. */
  usage?: Record<string, number>;
}

export interface FakeLog {
  permissionOutcome?: unknown;
  readResult?: { ok: boolean; content?: string; error?: string };
  prompts: string[];
  cancelled: number;
  sessionMeta?: unknown;
  /** The client's name and version from initialize. */
  clientInfo?: unknown;
  /** The `systemPrompt` of session/new, if any. */
  systemPrompt?: unknown;
  /** session/resume calls: the session ids asked for. */
  resumed: string[];
  /** session/new calls. */
  created: number;
  /** session/set_config_option calls: configId=value. */
  configSets: string[];
  /** Non-text content blocks per prompt turn, as "type:mimeType:uri". */
  blocks: string[][];
}

/** In-process ACP agent that follows a script per prompt turn. */
export function fakeAcpAgent(scripts: FakeScript[], opts: { modeId?: string; models?: { current: string; ids: string[] }; systemPrompt?: boolean; resume?: "ok" | "fail"; promptCapabilities?: { image?: boolean; embeddedContext?: boolean } } = {}): { app: AgentApp; log: FakeLog } {
  const log: FakeLog = { prompts: [], cancelled: 0, configSets: [], resumed: [], created: 0, blocks: [] };
  let turn = 0;
  let cancel: (() => void) | null = null;

  const app = agent({ name: "fake" })
    .onRequest(methods.agent.initialize, ({ params }) => {
      log.clientInfo = params.clientInfo;
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {
          sessionCapabilities: { ...(opts.systemPrompt ? { systemPrompt: {} } : {}), ...(opts.resume ? { resume: {} } : {}) },
          ...(opts.promptCapabilities ? { promptCapabilities: opts.promptCapabilities } : {}),
        },
        agentInfo: { name: "fake-agent", version: "1.0.0" },
        authMethods: [],
      };
    })
    .onRequest(methods.agent.session.resume, ({ params }) => {
      log.resumed.push(params.sessionId);
      if (opts.resume === "fail") throw new Error("no such session");
      return opts.modeId ? { modes: { currentModeId: opts.modeId, availableModes: [{ id: opts.modeId, name: opts.modeId }] } } : {};
    })
    .onRequest(methods.agent.session.new, ({ params }) => {
      log.created++;
      log.sessionMeta = params._meta;
      log.systemPrompt = params.systemPrompt;
      const modes = opts.modeId ? { modes: { currentModeId: opts.modeId, availableModes: [{ id: opts.modeId, name: opts.modeId }] } } : {};
      const configOptions = opts.models
        ? {
            configOptions: [
              {
                id: "model",
                name: "Model",
                category: "model",
                type: "select" as const,
                currentValue: opts.models.current,
                options: [{ group: "all", name: "All", options: opts.models.ids.map((id) => ({ value: id, name: id.toUpperCase() })) }],
              },
            ],
          }
        : {};
      return { sessionId: "s1", ...modes, ...configOptions };
    })
    .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
      log.configSets.push(`${params.configId}=${String(params.value)}`);
      return { configOptions: [] };
    })
    .onNotification(methods.agent.session.cancel, () => {
      log.cancelled++;
      cancel?.();
    })
    .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
      const script = scripts[turn++] ?? { chunks: ["(no script)"] };
      log.prompts.push(params.prompt.map((b) => (b.type === "text" ? b.text : "")).join(""));
      log.blocks.push(
        params.prompt.flatMap((b) =>
          b.type === "image" ? [`image:${b.mimeType}:${b.uri ?? ""}`] : b.type === "resource" ? [`resource:${"blob" in b.resource ? b.resource.mimeType : "text"}:${b.resource.uri}`] : [],
        ),
      );
      if (script.fail) throw new Error(script.fail);

      if (script.permission) {
        const res = await client.request<RequestPermissionResponse>(methods.client.session.requestPermission, {
          sessionId: params.sessionId,
          toolCall: {
            toolCallId: "t1",
            kind: script.permission.kind,
            title: script.permission.title,
            locations: script.permission.locations?.map((p) => ({ path: p })),
          },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "always", name: "Always", kind: "allow_always" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        });
        log.permissionOutcome = res.outcome;
      }

      if (script.readPath) {
        try {
          const r = await client.request(methods.client.fs.readTextFile, { sessionId: params.sessionId, path: script.readPath });
          log.readResult = { ok: true, content: r.content };
        } catch (e) {
          log.readResult = { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
      }

      if (script.hang) {
        await new Promise<void>((resolve) => (cancel = resolve));
        return { stopReason: "cancelled" as const };
      }

      if (script.answerAfterMs) await new Promise((resolve) => setTimeout(resolve, script.answerAfterMs));

      for (const text of script.chunks) {
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
        });
      }
      return { stopReason: "end_turn" as const, ...(script.usage ? { usage: script.usage } : {}) };
    });

  return { app, log };
}
