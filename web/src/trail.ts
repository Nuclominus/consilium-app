/** The way back: what each history entry knows about the one before it, and what a page left there. */

export interface EntryState {
  key: string;
  /** Entries before this one inside the app; 0 has nowhere to go back to. */
  depth: number;
  /** Address of the entry before, to name the way back. */
  from?: string;
}

let made = 0;
const newKey = (): string => `${Date.now().toString(36)}-${++made}`;

export const entryOf = (state: unknown): EntryState | null => {
  const s = state as Partial<EntryState> | null;
  return s && typeof s === "object" && typeof s.key === "string" && typeof s.depth === "number" ? (s as EntryState) : null;
};

export const firstEntry = (): EntryState => ({ key: newKey(), depth: 0 });
export const nextEntry = (now: EntryState, address: string): EntryState => ({ key: newKey(), depth: now.depth + 1, from: address });
/** Another page in the place of this one: the same way back, nothing kept from the page it replaces. */
export const insteadOf = (now: EntryState): EntryState => ({ ...now, key: newKey() });

/** Entries whose state is kept; far more than anyone walks back through. */
const MAX_ENTRIES = 60;

/** Selections and scroll positions by history entry, so that going back finds the page as it was left. */
export class Kept {
  private entries = new Map<string, Map<string, unknown>>();

  get<T>(key: string, name: string): T | undefined {
    return this.entries.get(key)?.get(name) as T | undefined;
  }

  has(key: string, name: string): boolean {
    return this.entries.get(key)?.has(name) ?? false;
  }

  set(key: string, name: string, value: unknown): void {
    const values = this.entries.get(key) ?? new Map<string, unknown>();
    this.entries.delete(key);
    this.entries.set(key, values);
    values.set(name, value);
    while (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!);
  }
}
