import { Fragment } from "preact";
import { providerLine, seatColor, seatTitle, type SessionView } from "../model";
import { roleIcon } from "../roleIcons";
import type { SessionDetail } from "../types";
import { t } from "../i18n";
import { Dot } from "./ReportFacts";
import { RoundTable } from "./RoundTable";
import { SeatAvatar } from "./SeatAvatar";
import { Trail } from "./Trail";

const pct = (c: number) => `${Math.round(c * 100)}%`;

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

  const consensus = a.consensus ?? [];

  return (
    <div class="map enter">
      <h2>{t("Participants")}</h2>
      <section class="map-card map-seats">
        <RoundTable size={104} panel={detail.id} seats={seats.map((s) => ({ id: s.id, color: s.color, icon: roleIcon(s.role), label: title(s.id) }))} />
        <ul>
          {seats.map((s) => (
            <li key={s.id}>
              <SeatAvatar role={s.role} color={s.color} size={34} ring confidence={(a.confidence[s.id] ?? []).filter((c) => typeof c === "number").at(-1) ?? 0} />
              <span class="col-text">
                <b class="one-line">{title(s.id)}</b>
                <span class="one-line">{providerLine(s.provider, s.usedModel ?? s.model)}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <div class="map-grid">
        <section class="map-card">
          <h2>{t("How confidence changed")}</h2>
          {seats.map((s) => {
            const points = (a.confidence[s.id] ?? []).map((c, ri) => ({ c, round: a.rounds[ri]! })).filter((p): p is { c: number; round: number } => p.c !== null && p.c !== undefined);
            if (points.length === 0) return null;
            const label = points.map((p) => `${roundName(p.round)} ${pct(p.c)}`);
            return (
              <div class="rail-trail" key={s.id}>
                <div class="rail-trail-head">
                  <Dot color={seatColor(s.color)} />
                  <span class="name">{title(s.id)}</span>
                  <span class="val">{points.length > 1 ? `${pct(points[0]!.c)} → ${pct(points.at(-1)!.c)}` : pct(points[0]!.c)}</span>
                </div>
                <Trail color={seatColor(s.color)} points={points.map((p) => p.c)} label={`${title(s.id)}: ${label.join(", ")}`} titles={label} />
              </div>
            );
          })}
          <span class="map-note">
            {t("hollow circle: opening · filled: final")}
            {moved && Math.abs(moved.delta) >= 0.05 && (
              <>
                <br />
                {t("{name} moved the most: {delta} pp of confidence.", { name: title(moved.seat), delta: `${moved.delta > 0 ? "+" : ""}${Math.round(moved.delta * 100)}` })}
              </>
            )}
          </span>
        </section>

        {consensus.length > 0 && (
          <section class="map-card">
            <h2 title={t("average confidence × how little positions moved")}>{t("Consensus by round")}</h2>
            <div class="columns">
              {consensus.map((c, i) => (
                <div class={`column${i === consensus.length - 1 ? " last" : ""}`} key={c.round} title={t("average confidence {c}, changed conclusion: {n} of {total}, refined: {r}", { c: pct(c.avgConfidence), n: c.changed, total: c.total, r: c.refined ?? 0 })}>
                  <b>{pct(c.score)}</b>
                  <i style={`height:${Math.max(c.score * 124, 6)}px`} />
                  <span>{roundName(c.round)}</span>
                </div>
              ))}
            </div>
            <span class="map-note">{t("A hint for the moderator, not a vote: it rises when participants are sure and stop changing their minds.")}</span>
          </section>
        )}
      </div>

        <h2>{t("Who agrees with whom")}</h2>
        <section class="map-card">
          {a.rounds.length < 2 ? (
            <p class="muted" style="margin:0;font-size:13px">
              {t("Appears after the first critique round.")}
            </p>
          ) : (
            <>
              <div class="matrix" style={`grid-template-columns: minmax(90px, 1.1fr) repeat(${seats.length}, minmax(0, 1fr))`} role="table" aria-label={t("Participants' agreement")}>
                <span role="columnheader" />
                {seats.map((s) => (
                  <span key={s.id} class="col" role="columnheader" aria-label={seatTitle(s, stanceTitles)} title={seatTitle(s, stanceTitles)}>
                    {seatTitle(s, stanceTitles)}
                  </span>
                ))}
                {seats.map((row) => (
                  <Fragment key={row.id}>
                    <span class="head" role="rowheader" title={seatTitle(row, stanceTitles)}>
                      <SeatAvatar role={row.role} color={row.color} size={24} />
                      <span class="one-line">{seatTitle(row, stanceTitles)}</span>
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
                          class={share === null ? "none" : undefined}
                          style={share === null ? undefined : `background:${mix(share)}`}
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

        <h2>{t("Theses by round")}</h2>
        <section class="map-card">
          {seats.map((s) => {
            const theses = a.theses[s.id] ?? [];
            const first = theses[0];
            const last = theses.length > 1 ? theses.at(-1) : undefined;
            return (
              <div key={s.id} class="thesis-row">
                <SeatAvatar role={s.role} color={s.color} size={30} />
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
  );
}

/** From the warm tint of disagreement to the teal of agreement. */
function mix(share: number): string {
  return `color-mix(in srgb, var(--agree) ${Math.round(share * 100)}%, var(--disagree))`;
}
