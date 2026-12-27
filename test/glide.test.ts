import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Glide, GLIDE_OUT_MS, type GlidePhase } from "../web/src/glide.js";

const start = (open: boolean) => {
  const seen: GlidePhase[] = [];
  return { seen, glide: new Glide(open, (p) => seen.push(p)) };
};

describe("a gliding box", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("keeps its content until the closing has finished", () => {
    const { glide, seen } = start(true);
    glide.set(false);
    vi.advanceTimersByTime(GLIDE_OUT_MS - 1);
    expect(seen).toEqual(["closing"]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["closing", "gone"]);
  });

  it("does not move when it opens again within the wait", () => {
    const { glide, seen } = start(true);
    glide.set(false, 180);
    vi.advanceTimersByTime(179);
    glide.set(true);
    vi.runAllTimers();
    expect(seen).toEqual(["waiting", "open"]);
  });

  it("turns back halfway, and the content never goes", () => {
    const { glide, seen } = start(true);
    glide.set(false);
    vi.advanceTimersByTime(GLIDE_OUT_MS / 2);
    glide.set(true);
    vi.runAllTimers();
    expect(seen).toEqual(["closing", "open"]);
  });

  it("closes at once when the wait is dropped, and only once", () => {
    const { glide, seen } = start(true);
    glide.set(false, 180);
    vi.advanceTimersByTime(50);
    glide.set(false);
    expect(glide.phase).toBe("closing");
    vi.advanceTimersByTime(GLIDE_OUT_MS - 1);
    glide.set(false, 180);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["waiting", "closing", "gone"]);
  });

  it("stays gone while it is closed", () => {
    const { glide, seen } = start(false);
    glide.set(false, 180);
    vi.runAllTimers();
    expect(seen).toEqual([]);
  });
});
