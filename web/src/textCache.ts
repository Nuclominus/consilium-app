/** Strings that are costly to make, by key: the least recently used ones go first when either limit is passed. */
export class TextCache {
  private readonly items = new Map<string, string>();
  private chars = 0;

  constructor(
    private readonly maxItems: number,
    private readonly maxChars: number,
  ) {}

  get(key: string, make: () => string): string {
    let value = this.items.get(key);
    if (value === undefined) {
      value = make();
      this.chars += key.length + value.length;
    } else this.items.delete(key);
    this.items.set(key, value);
    for (const [k, v] of this.items) {
      if (this.items.size <= this.maxItems && this.chars <= this.maxChars) break;
      this.items.delete(k);
      this.chars -= k.length + v.length;
    }
    return value;
  }

  get size(): number {
    return this.items.size;
  }
}
