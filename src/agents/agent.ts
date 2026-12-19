import type { AgentEvent, AgentTurnResult } from "./acp-agent.js";

/** What the orchestrator needs from a participant, whatever the transport. */
export interface ConsiliumAgent {
  readonly name: string;
  readonly transport: "acp" | "headless" | "api" | "fake" | "demo";
  /** The model that answers, as far as the agent has told; undefined while unknown. */
  readonly model?: string;
  start(timeoutMs?: number): Promise<unknown>;
  send(prompt: string, opts?: { timeoutMs?: number; onEvent?: (e: AgentEvent) => void }): Promise<AgentTurnResult>;
  close(): Promise<void>;
}
