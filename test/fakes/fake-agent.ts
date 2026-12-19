import type { AgentTurnResult } from "../../src/agents/acp-agent.js";
import type { ConsiliumAgent } from "../../src/agents/agent.js";
import type { AgentFactory, AgentRequest } from "../../src/agents/factory.js";

export type Reply = string | { error: NonNullable<AgentTurnResult["error"]> };
export type Script = (prompt: string, turn: number) => Reply;

export class FakeAgent implements ConsiliumAgent {
  readonly transport = "fake" as const;
  readonly prompts: string[] = [];
  /** Timeout of each turn, as the orchestrator passed it. */
  readonly timeouts: (number | undefined)[] = [];
  closed = false;
  model?: string;
  constructor(readonly name: string, private readonly script: Script, private readonly failStart = false) {}
  async start(): Promise<void> {
    if (this.failStart) throw new Error(`${this.name} cannot start`);
  }
  async send(prompt: string, opts: { timeoutMs?: number } = {}): Promise<AgentTurnResult> {
    this.timeouts.push(opts.timeoutMs);
    const reply = this.script(prompt, this.prompts.length);
    this.prompts.push(prompt);
    if (typeof reply === "string") return { ok: true, text: reply, stopReason: "end_turn", events: [], durationMs: 1 };
    return { ok: false, text: "", error: reply.error, events: [], durationMs: 1 };
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

export function position(thesis: string, extra: Record<string, unknown> = {}): string {
  return `Some reasoning about ${thesis}.\n\n\`\`\`json\n${JSON.stringify({ thesis, arguments: ["arg"], sources: ["https://example.com"], confidence: 0.7, open_questions: [], ...extra })}\n\`\`\``;
}

/** Default behaviour: participants answer with positions, the moderator continues and writes a report. */
export function defaultScript(name: string): Script {
  if (name.startsWith("moderator")) {
    return (prompt) =>
      prompt.includes('{"title"') ? '```json\n{"title": "Short title"}\n```' : prompt.includes('"continue"') ? '```json\n{"continue": true, "reason": "new arguments"}\n```' : `## Short answer\nReport by ${name}.`;
  }
  return (_prompt, turn) => position(`${name} view ${turn}`);
}

export function fakeFactory(overrides: Record<string, Script | "fail-start"> = {}) {
  const agents = new Map<string, FakeAgent>();
  const requests: AgentRequest[] = [];
  const factory: AgentFactory = async (req) => {
    requests.push(req);
    const o = overrides[req.name];
    const agent = new FakeAgent(req.name, o && o !== "fail-start" ? o : defaultScript(req.name), o === "fail-start");
    agents.set(req.name, agent);
    return agent;
  };
  return { factory, agents, requests };
}
