import { describe, expect, it } from "vitest";
import { analyzePositions, consensusOf, movement } from "../src/session/analysis.js";

const pos = (thesis: string, confidence: number, extra: Record<string, unknown> = {}) => ({
  thesis,
  arguments: [],
  sources: [],
  confidence,
  open_questions: [],
  agree_with: [],
  disagree_with: [],
  ...extra,
});

describe("analyzePositions", () => {
  it("scores consensus per critique round from confidence and changed positions", () => {
    const a = analyzePositions({
      seats: [
        { id: "x", label: "A" },
        { id: "y", label: "B" },
      ],
      answers: [
        { seat: "x", round: 0, position: pos("x0", 0.5) },
        { seat: "y", round: 0, position: pos("y0", 0.6) },
        { seat: "x", round: 1, position: pos("x1", 0.8, { changes: "Accepted B's point on cost" }) },
        { seat: "y", round: 1, position: pos("y1", 0.6, { changes: "none" }) },
        { seat: "x", round: 2, position: pos("x2", 0.9, { changes: "none" }) },
        { seat: "y", round: 2, position: pos("y2", 0.7) },
      ],
    });
    expect(a.consensus).toEqual([
      { round: 1, score: 0.35, avgConfidence: 0.7, changed: 1, total: 2 },
      { round: 2, score: 0.6, avgConfidence: 0.8, changed: 0, refined: 1, total: 2 },
    ]);
  });

  it("counts a refinement as a small move and a changed conclusion as a full one", () => {
    const a = analyzePositions({
      seats: [
        { id: "x", label: "A" },
        { id: "y", label: "B" },
        { id: "z", label: "C" },
      ],
      answers: [
        { seat: "x", round: 0, position: pos("x0", 0.6) },
        { seat: "y", round: 0, position: pos("y0", 0.8) },
        { seat: "z", round: 0, position: pos("z0", 0.8) },
        { seat: "x", round: 1, position: pos("x1", 0.6, { changes: "added a caveat", shift: "refined" }) },
        { seat: "y", round: 1, position: pos("y1", 0.8, { changes: "clarified wording", shift: "refined" }) },
        { seat: "z", round: 1, position: pos("z1", 0.7, { changes: "now recommend REST", shift: "changed" }) },
      ],
    });
    // moved = (0.2 + 0.2 + 1) / 3; score = 0.7 * (1 - 0.4667)
    expect(a.consensus).toEqual([{ round: 1, score: 0.37, avgConfidence: 0.7, changed: 1, refined: 2, total: 3 }]);
  });

  it("does not drop to zero when everyone only refined", () => {
    const refined = (c: number) => pos("t", c, { changes: "more detail", shift: "refined" });
    expect(consensusOf([refined(0.65), refined(0.72), refined(0.76)])?.score).toBe(0.57);
  });

  it("falls back to the confidence move when the shift is missing", () => {
    expect(movement(pos("t", 0.76, { changes: "lowered confidence" }), pos("t", 0.84))).toBeCloseTo(0.4);
    expect(movement(pos("t", 0.8, { changes: "none" }), pos("t", 0.5))).toBe(0);
    expect(movement(pos("t", 0.8, { changes: "something" }))).toBe(0.2);
  });

  it("tracks confidence, agreement and theses per seat", () => {
    const a = analyzePositions({
      seats: [
        { id: "x", label: "A" },
        { id: "y", label: "B" },
      ],
      answers: [
        { seat: "x", round: 0, position: pos("x0", 0.5) },
        { seat: "y", round: 0, position: pos("y0", 0.8) },
        { seat: "x", round: 1, position: pos("x1", 0.7, { changes: "moved", agree_with: ["Participant B: fair point"], disagree_with: ["Учасник B: ні"] }) },
        { seat: "y", round: 1, position: null },
      ],
    });
    expect(a.rounds).toEqual([0, 1]);
    expect(a.confidence).toEqual({ x: [0.5, 0.7], y: [0.8, null] });
    expect(a.agreement.x).toEqual({ y: { agree: 1, disagree: 1 } });
    expect(a.theses.x).toEqual([{ round: 0, thesis: "x0" }, { round: 1, thesis: "x1", changes: "moved" }]);
    expect(a.mostMoved).toEqual({ seat: "x", delta: 0.2 });
  });
});
