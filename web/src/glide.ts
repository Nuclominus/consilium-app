/** "waiting": closed by the caller, still fully shown in case it opens again at once. */
export type GlidePhase = "open" | "waiting" | "closing" | "gone";

/** Matches the closing transition of .glide-box. */
export const GLIDE_OUT_MS = 320;

/** When a gliding box starts to close and when its content may go. Opening again at any point cancels both. */
export class Glide {
  phase: GlidePhase;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    open: boolean,
    private readonly onPhase: (phase: GlidePhase) => void,
  ) {
    this.phase = open ? "open" : "gone";
  }

  set(open: boolean, waitMs = 0): void {
    if (open) return this.to("open");
    if (this.phase === "closing" || this.phase === "gone") return;
    if (waitMs > 0) this.to("waiting", waitMs, () => this.close());
    else this.close();
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private close(): void {
    this.to("closing", GLIDE_OUT_MS, () => this.to("gone"));
  }

  private to(phase: GlidePhase, ms?: number, then?: () => void): void {
    clearTimeout(this.timer);
    if (then) this.timer = setTimeout(then, ms);
    if (phase === this.phase) return;
    this.phase = phase;
    this.onPhase(phase);
  }
}
