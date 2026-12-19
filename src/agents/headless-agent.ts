import { classifyError, type AgentEvent, type AgentTurnResult } from "./acp-agent.js";
import type { ConsiliumAgent } from "./agent.js";
import type { ProviderSpec } from "./providers.js";

/**
 * Fallback transport: one `-p` call per turn. The CLI keeps no state between calls,
 * so this agent replays its own conversation in every prompt.
 */
export class HeadlessAgent implements ConsiliumAgent {
  readonly transport = "headless" as const;
  private readonly history: { prompt: string; answer: string }[] = [];

  constructor(
    readonly name: string,
    private readonly spec: ProviderSpec,
    private readonly workdir: string,
    readonly model?: string,
  ) {}

  async start(): Promise<void> {}

  async send(prompt: string, opts: { timeoutMs?: number; onEvent?: (e: AgentEvent) => void } = {}): Promise<AgentTurnResult> {
    const started = Date.now();
    const full = this.history.length
      ? `${this.history.map((h, i) => `<turn ${i + 1}>\n<prompt>\n${h.prompt}\n</prompt>\n<your_answer>\n${h.answer}\n</your_answer>\n</turn>`).join("\n")}\n\nContinue the same conversation. New message:\n${prompt}`
      : prompt;
    const r = await this.spec.headless(full, { cwd: this.workdir, timeoutMs: opts.timeoutMs ?? 300_000, model: this.model });
    const events: AgentEvent[] = r.text ? [{ type: "text", text: r.text }] : [];
    if (r.text) opts.onEvent?.({ type: "text", text: r.text });
    if (!r.ok) {
      const kind = r.run.timedOut ? "timeout" : classifyError(new Error(r.error ?? "failed"), r.run.stderr).kind;
      return { ok: false, text: r.text, events, durationMs: Date.now() - started, error: { kind, message: r.error ?? "failed" } };
    }
    this.history.push({ prompt, answer: r.text });
    return { ok: true, text: r.text, stopReason: "end_turn", events, durationMs: Date.now() - started };
  }

  async close(): Promise<void> {}
}
