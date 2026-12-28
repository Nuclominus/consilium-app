export const HOLD_KEYS = { AltRight: "⌥", MetaRight: "⌘", ControlRight: "⌃" } as const;
export type HoldKeyCode = keyof typeof HOLD_KEYS;

/** Long enough that typing a special character with Option does not turn the microphone on. */
export const HOLD_MS = 350;

const FLAGS = { AltRight: "altKey", MetaRight: "metaKey", ControlRight: "ctrlKey" } as const;
type Key = Pick<KeyboardEvent, "code" | "repeat" | "isComposing" | "altKey" | "metaKey" | "ctrlKey" | "shiftKey">;

export class HoldKey {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private talking = false;

  constructor(
    private readonly key: () => HoldKeyCode | null,
    private readonly on: { start: () => boolean; release: () => void; cancel: () => void },
  ) {}

  down(e: Key): void {
    const key = this.key();
    if (e.code !== key) return this.interrupt(e.code === "Escape");
    if (e.repeat || this.timer !== undefined || this.talking || e.isComposing) return;
    const others = (["altKey", "metaKey", "ctrlKey", "shiftKey"] as const).some((flag) => flag !== FLAGS[key] && e[flag]);
    if (others) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.talking = this.on.start();
    }, HOLD_MS);
  }

  up(e: Pick<Key, "code">): void {
    if (e.code === this.key()) this.release();
  }

  /** A mouse event says the key is up although its key-up never came. */
  pointer(e: Pick<Key, "altKey" | "metaKey" | "ctrlKey">, pressed: boolean): void {
    const key = this.key();
    if (key && !e[FLAGS[key]]) this.release();
    else if (pressed) this.forget();
  }

  release(): void {
    this.forget();
    if (!this.talking) return;
    this.talking = false;
    this.on.release();
  }

  /** Another key: the person is typing. Esc is left to the dictation, which keeps it from the page. */
  private interrupt(esc: boolean): void {
    this.forget();
    if (!this.talking) return;
    this.talking = false;
    if (!esc) this.on.cancel();
  }

  private forget(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
