import type { Attachment } from "../materials/attachments.js";
import type { AgentEvent, AgentTurnResult } from "./acp-agent.js";

export interface SendOptions {
  timeoutMs?: number;
  onEvent?: (e: AgentEvent) => void;
  /** PDFs and images to send as content where the agent accepts them; others ignore this. */
  attachments?: Attachment[];
}

/** What the orchestrator needs from a participant, whatever the transport. */
export interface ConsiliumAgent {
  readonly name: string;
  readonly transport: "acp" | "headless" | "api" | "fake" | "demo";
  /** The model that answers, as far as the agent has told; undefined while unknown. */
  readonly model?: string;
  /** The agent's own session id, when it has one that another process can resume (ACP). */
  readonly sessionId?: string;
  /** `start()` continued an earlier session instead of opening a new one. */
  readonly resumed?: boolean;
  start(timeoutMs?: number): Promise<unknown>;
  send(prompt: string, opts?: SendOptions): Promise<AgentTurnResult>;
  close(): Promise<void>;
}
