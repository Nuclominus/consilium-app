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
  /** Consensus score after each critique round (round 0 has no "changes" to measure). */
  consensus: ({ round: number } & Consensus)[];
}

/**
 * How settled a round is: average confidence × (1 − how much the participants moved).
 * 1 means everyone is sure and nobody moved; it drops when confidence is low or minds change.
 * A refinement (same conclusion, more detail) moves it only a little.
 * A hint for the moderator and the reader, not a vote.
 */
export interface Consensus {
  score: number;
  avgConfidence: number;
  /** Participants whose main conclusion moved this round. */
  changed: number;
  /** Participants who kept their conclusion and only refined it. */
  refined?: number;
  total: number;
}

/** How much a refinement counts against the score, next to a full change (1). */
const REFINED_WEIGHT = 0.2;
/** Without a `shift` field, a confidence move this big (or bigger) counts as a full change. */
const FULL_CONFIDENCE_MOVE = 0.2;

const saysChanged = (p: Position) => !!p.changes && !/^\s*(none|no|нема[єе]?|немає|ні)\s*\.?\s*$/i.test(p.changes);

/**
 * How far one position moved this round, 0..1. Uses the participant's own `shift` when given;
 * otherwise 0 when `changes` says "none"; otherwise the size of its confidence move against the
 * previous round; otherwise (no previous
 * position) treats any named change as a refinement.
 */
export function movement(p: Position, previous?: Position | null): number {
  if (p.shift === "changed") return 1;
  if (p.shift === "refined") return REFINED_WEIGHT;
  if (p.shift === "none") return 0;
  if (p.changes !== undefined && !saysChanged(p)) return 0;
  if (previous) return Math.min(1, Math.abs(p.confidence - previous.confidence) / FULL_CONFIDENCE_MOVE);
  return saysChanged(p) ? REFINED_WEIGHT : 0;
}

/** `previous[i]` is the same participant's position in the round before, when known. */
export function consensusOf(positions: (Position | null | undefined)[], previous: (Position | null | undefined)[] = []): Consensus | null {
  const given = positions.map((p, i) => [p, previous[i]] as const).filter((x): x is readonly [Position, Position | null | undefined] => !!x[0]);
  if (given.length === 0) return null;
  const avgConfidence = given.reduce((sum, [p]) => sum + p.confidence, 0) / given.length;
  const moves = given.map(([p, prev]) => movement(p, prev));
  const changed = moves.filter((m) => m >= 0.5).length;
  const refined = moves.filter((m) => m > 0 && m < 0.5).length;
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const moved = moves.reduce((sum, m) => sum + m, 0) / given.length;
  return { score: round2(avgConfidence * (1 - moved)), avgConfidence: round2(avgConfidence), changed, ...(refined ? { refined } : {}), total: given.length };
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
  const consensus: PositionAnalysis["consensus"] = [];
  for (const round of rounds) {
    if (round === 0) continue;
    // The latest answer of each seat in this round (a format fix may repeat a turn).
    const bySeat = new Map<string, Position | null>();
    for (const a of input.answers) if (a.round === round && (a.position || !bySeat.has(a.seat))) bySeat.set(a.seat, a.position);
    const prevRound = rounds[rounds.indexOf(round) - 1];
    const prevBySeat = new Map<string, Position | null>();
    for (const a of input.answers) if (a.round === prevRound && (a.position || !prevBySeat.has(a.seat))) prevBySeat.set(a.seat, a.position);
    const c = consensusOf([...bySeat.values()], [...bySeat.keys()].map((seat) => prevBySeat.get(seat)));
    if (c) consensus.push({ round, ...c });
  }
  return { rounds, confidence, agreement, theses, ...(mostMoved ? { mostMoved } : {}), consensus };
}
