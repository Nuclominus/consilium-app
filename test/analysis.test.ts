import { describe, expect, it } from "vitest";
import { analyzePositions } from "../src/session/analysis.js";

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
