import { t, tn } from "../i18n";
import { seatColors } from "../../../src/session/seat-colors.js";
import { chatTitle, seatBg } from "../model";
import type { Depth } from "../types";

export const DEPTHS: { id: Depth; label: string }[] = [
  { id: "fast", label: "Fast" },
  { id: "standard", label: "Standard" },
  { id: "deep", label: "Deep" },
];

/** What a depth changes, under its control: how thorough every turn of every participant is. */
export const DEPTH_HINTS: Record<Depth, string> = {
  fast: "every turn: up to ~200 words, at most two searches",
  standard: "every turn: up to ~400 words, key facts checked",
  deep: "every turn: up to ~700 words, several sources per claim",
};

export interface PreviousSession {
  id: string;
  question: string;
  title?: string;
}

/** Chips for earlier sessions whose reports go along as context. */
export function PreviousChips({ items, current, onRemove }: { items: PreviousSession[]; current?: string; onRemove: (id: string) => void }) {
  return (
    <>
      {items.map((p) => (
        <span key={p.id} class="ctx-chip enter" title={p.question}>
          <span class="kind">{t("Session")}</span>
          <span class="label">{p.id === current ? t("this session's report") : chatTitle(p)}</span>
          <button type="button" aria-label={t("Remove session {title}", { title: chatTitle(p) })} onClick={() => onRemove(p.id)}>
            ×
          </button>
        </span>
      ))}
    </>
  );
}

export const roundsLabel = (n: number) => (n === 0 ? t("no critique") : tn(n, "{n} critique round", "{n} critique rounds"));

/** A depth's label in the interface language. */
export const depthLabel = (d: Depth | undefined) => t(DEPTHS.find((x) => x.id === d)?.label ?? "Standard");

/** Seat dots: the panel at a glance. */
export function SeatStack({ seats }: { seats: { color?: number }[] }) {
  return (
    <span class="stack" aria-hidden="true">
      {seatColors(seats).slice(0, 5).map((c, i) => (
        <span key={i} style={`background:${seatBg(c)}`} />
      ))}
    </span>
  );
}
