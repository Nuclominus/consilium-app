import { Fragment } from "preact";
import { initials, seatColor, seatTitle, type SessionView } from "../model";
import type { SessionDetail } from "../types";
import { t } from "../i18n";
import { pt } from "../i18n/presets";

const pct = (c: number) => `${Math.round(c * 100)}%`;
/** Keeps the dots inside the rounded track. */
const at = (c: number) => `${4 + c * 92}%`;

export function MapView({ detail, view, stanceTitles }: { detail: SessionDetail; view: SessionView; stanceTitles: Record<string, string> }) {
  const a = detail.analysis;
  const seats = view.seats;
  if (seats.length === 0 || a.rounds.length === 0) return <div class="empty enter">{t("The map appears after the participants' first answers.")}</div>;
  const title = (id: string) => {
    const s = seats.find((x) => x.id === id);
    return s ? seatTitle(s, stanceTitles) : id;
  };
  const moved = a.mostMoved;
  const roundName = (r: number) => (r === 0 ? t("Opening") : t("Critique {n}", { n: r }));

  return (
    <div class="map enter">
      <div class="legend" aria-label={t("Participants")}>
        {seats.map((s, i) => (
          <span key={s.id}>
            <i style={`background:${seatColor(i)}`} />
            {seatTitle(s, stanceTitles)}
          </span>
        ))}
        <span class="grow" />
        <span class="muted">{t("hollow circle: opening · filled: final")}</span>
      </div>

      <section class="map-card">
        <div class="head">
          <h2>{t("How confidence changed")}</h2>
          <span class="muted" style="font-size:12px">
            0% · 50% · 100%
          </span>
        </div>
        {seats.map((s, i) => {
          const points = (a.confidence[s.id] ?? []).map((c, ri) => ({ c, round: a.rounds[ri]! })).filter((p): p is { c: number; round: number } => p.c !== null && p.c !== undefined);
          if (points.length === 0) return null;
          const color = seatColor(i);
          const lo = Math.min(...points.map((p) => p.c));
          const hi = Math.max(...points.map((p) => p.c));
          const first = points[0]!;
          const last = points.at(-1)!;
          return (
            <div class="trail-row" key={s.id}>
              <span class="name" title={seatTitle(s, stanceTitles)}>
                {seatTitle(s, stanceTitles)}
              </span>
              <span class="trail" role="img" aria-label={`${seatTitle(s, stanceTitles)}: ${points.map((p) => `${roundName(p.round)} ${pct(p.c)}`).join(", ")}`}>
                <span class="line" style={`left:${at(lo)};width:${(hi - lo) * 92}%;background:${color}`} />
                {points.map((p, k) => (
                  <span
                    key={p.round}
                    class={`pt${k === 0 ? " first" : ""}${k === points.length - 1 && points.length > 1 ? " last" : ""}`}
                    style={`left:${at(p.c)};border-color:${color};${k === points.length - 1 && points.length > 1 ? `background:${color}` : ""}`}
                    title={`${roundName(p.round)}: ${pct(p.c)}`}
                  />
                ))}
              </span>
              <span class="val">{points.length > 1 ? `${pct(first.c)} → ${pct(last.c)}` : pct(first.c)}</span>
            </div>
          );
        })}
        {moved && Math.abs(moved.delta) >= 0.05 && (
          <span class="muted" style="font-size:13px">
            {t("{name} moved the most: {delta} pp of confidence.", { name: title(moved.seat), delta: `${moved.delta > 0 ? "+" : ""}${Math.round(moved.delta * 100)}` })}
          </span>
        )}
      </section>

      {a.consensus && a.consensus.length > 0 && (
        <section class="map-card">
          <div class="head">
            <h2>{t("Consensus by round")}</h2>
            <span class="muted" style="font-size:12px">
              {t("average confidence × how little positions moved")}
            </span>
          </div>
          {a.consensus.map((c) => (
            <div class="trail-row" key={c.round}>
              <span class="name">{roundName(c.round)}</span>
              <span class="trail" role="img" aria-label={`${roundName(c.round)}: ${pct(c.score)}`}>
                <span class="bar" style={`width:${Math.max(c.score * 100, 2)}%`} />
              </span>
              <span class="val" title={t("average confidence {c}, changed conclusion: {n} of {total}, refined: {r}", { c: pct(c.avgConfidence), n: c.changed, total: c.total, r: c.refined ?? 0 })}>
                {pct(c.score)}
              </span>
            </div>
          ))}
          <span class="muted" style="font-size:12px;line-height:1.4">
            {t("A hint for the moderator, not a vote: it rises when participants are sure and stop changing their minds.")}
          </span>
        </section>
      )}

      <div class="map-grid">
        <section class="map-card">
          <h2>{t("Who agrees with whom")}</h2>
          {a.rounds.length < 2 ? (
            <p class="muted" style="margin:0;font-size:13px">
              {t("Appears after the first critique round.")}
            </p>
          ) : (
            <>
              <div class="matrix" style={`grid-template-columns: minmax(64px, 1.3fr) repeat(${seats.length}, minmax(0, 1fr))`} role="table" aria-label={t("Participants' agreement")}>
                <span role="columnheader" />
                {seats.map((s, i) => (
                  <span key={s.id} class="col" role="columnheader" style={`font-weight:600;color:${seatColor(i)}`} title={seatTitle(s, stanceTitles)}>
                    {initials(pt(s.role.title))}
                  </span>
                ))}
                {seats.map((row) => (
                  <Fragment key={row.id}>
                    <span class="head" role="rowheader" title={seatTitle(row, stanceTitles)}>
                      {pt(row.role.title)}
                    </span>
                    {seats.map((col) => {
                      if (col.id === row.id)
                        return (
                          <span key={col.id} class="muted" role="cell">
                            ·
                          </span>
                        );
                      const cell = a.agreement[row.id]?.[col.id];
                      const total = cell ? cell.agree + cell.disagree : 0;
                      const share = total ? cell!.agree / total : null;
                      return (
                        <span
                          key={col.id}
                          role="cell"
                          style={share === null ? "background:var(--ground);color:var(--muted)" : `background:${mix(share)};color:${share > 0.6 ? "var(--on-accent)" : "var(--ink)"}`}
                          title={cell ? t("accepted {a}, rejected {d}", { a: cell.agree, d: cell.disagree }) : t("did not mention")}
                        >
                          {share === null ? "·" : `${cell!.agree}/${total}`}
                        </span>
                      );
                    })}
                  </Fragment>
                ))}
              </div>
              <span class="muted" style="font-size:12px;line-height:1.4">
                {t("How many of the column participant's theses the row participant accepted, out of those they mentioned.")}
              </span>
            </>
          )}
        </section>

        <section class="map-card">
          <h2>{t("Theses by round")}</h2>
          {seats.map((s, i) => {
            const theses = a.theses[s.id] ?? [];
            const first = theses[0];
            const last = theses.length > 1 ? theses.at(-1) : undefined;
            return (
              <div key={s.id} class="thesis-row">
                <span class="avatar sm" aria-hidden="true" style={`background:${seatColor(i)}`}>
                  {initials(pt(s.role.title))}
                </span>
                <div>
                  {first && (
                    <span>
                      <span class="muted">{t("Opening")}:</span> {first.thesis}
                    </span>
                  )}
                  {last && (
                    <span>
                      <span class="muted">{last.round === a.rounds.at(-1) ? t("Final") : roundName(last.round)}:</span> <b style="font-weight:600">{last.thesis}</b>
                    </span>
                  )}
                  {last?.changes && last.changes !== "none" && (
                    <span class="muted" style="font-size:12px">
                      {t("What changed:")} {last.changes}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      </div>
    </div>
  );
}

/** Pale for disagreement to the accent for agreement. */
function mix(share: number): string {
  return `color-mix(in srgb, var(--green) ${Math.round(share * 100)}%, var(--accent-soft))`;
}
