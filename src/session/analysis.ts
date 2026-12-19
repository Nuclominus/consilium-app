import type { Position } from "../prompts/position.js";

/** What the position map shows; computed here so every client (web, desktop) gets the same numbers. */
export interface PositionAnalysis {
  rounds: number[];
  /** Confidence per seat per round (0..1), null where the seat gave no position. */
  confidence: Record<string, (number | null)[]>;
  /** agreement[a][b]: how often `a` accepted vs rejected points of `b` in critique rounds. */
  agreement: Record<string, Record<string, { agree: number; disagree: number }>>;
  /** Each seat's thesis per round, with what it said changed. */
  theses: Record<string, { round: number; thesis: string; changes?: string }[]>;
  /** Seat whose confidence moved most between its first and last position. */
  mostMoved?: { seat: string; delta: number };
}

export interface AnalysisInput {
  seats: { id: string; label: string }[];
  answers: { seat: string; round: number; position: Position | null }[];
}

const REF = [/Participant\s+([A-Z])\b/i, /Учасник\p{L}*\s+([A-ZА-ЯІЇЄҐ])(?![\p{L}])/u];

export function analyzePositions(input: AnalysisInput): PositionAnalysis {
  const rounds = [...new Set(input.answers.map((a) => a.round))].sort((a, b) => a - b);
  const byLabel = new Map(input.seats.map((s) => [s.label.toUpperCase(), s.id]));
  const confidence: PositionAnalysis["confidence"] = {};
  const agreement: PositionAnalysis["agreement"] = {};
  const theses: PositionAnalysis["theses"] = {};
  let mostMoved: PositionAnalysis["mostMoved"];

  for (const s of input.seats) {
    const mine = input.answers.filter((a) => a.seat === s.id && a.position);
    const latestByRound = new Map<number, Position>();
    for (const a of mine) latestByRound.set(a.round, a.position!);
    confidence[s.id] = rounds.map((r) => latestByRound.get(r)?.confidence ?? null);
    theses[s.id] = [...latestByRound].sort(([a], [b]) => a - b).map(([round, p]) => ({ round, thesis: p.thesis, ...(p.changes && p.changes !== "none" ? { changes: p.changes } : {}) }));

    const row: Record<string, { agree: number; disagree: number }> = {};
    for (const [round, p] of latestByRound) {
      if (round === 0) continue;
      const count = (items: string[], key: "agree" | "disagree") => {
        for (const item of items) {
          const m = REF.map((re) => re.exec(item)).find(Boolean);
          const other = m ? byLabel.get(m[1]!.toUpperCase()) : undefined;
          if (!other || other === s.id) continue;
          row[other] ??= { agree: 0, disagree: 0 };
          row[other][key]++;
        }
      };
      count(p.agree_with, "agree");
      count(p.disagree_with, "disagree");
    }
    agreement[s.id] = row;

    const vals = confidence[s.id]!.filter((v): v is number => v !== null);
    if (vals.length >= 2) {
      const delta = vals.at(-1)! - vals[0]!;
      if (!mostMoved || Math.abs(delta) > Math.abs(mostMoved.delta)) mostMoved = { seat: s.id, delta: Number(delta.toFixed(2)) };
    }
  }
  return { rounds, confidence, agreement, theses, ...(mostMoved ? { mostMoved } : {}) };
}
