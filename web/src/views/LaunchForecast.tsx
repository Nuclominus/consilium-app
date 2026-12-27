import { useEffect, useRef, useState } from "preact/hooks";
import type { ProviderForecast } from "../../../src/usage/forecast";
import { api } from "../api";
import { basisLabel, type LaunchChoice, launchForecast, type LaunchForecast, providerName, stopText, timeRange, useForecastHistory, useLabel, verdict, whenText } from "../forecast";
import { t } from "../i18n";
import { initials, seatColor } from "../model";
import type { Depth, PlannedLaunch, Usage } from "../types";
import { PROVIDERS } from "./PanelEditor";
import { Skel } from "./Skeleton";
import { Icon } from "./icons";

function ProviderRow({ p }: { p: ProviderForecast }) {
  const known = p.limit === "known";
  const expected = p.short ? 100 - p.percent! : Math.min(100 - (p.percent ?? 0), p.cost ?? 0);
  return (
    <li class={`forecast-row${p.short ? " short" : ""}`}>
      <span class="avatar sm" aria-hidden="true" style={`background:${seatColor(Math.max(0, (PROVIDERS as string[]).indexOf(p.provider)))}`}>
        {initials(providerName(p.provider))}
      </span>
      <div class="forecast-line">
        <span class="forecast-name">
          {providerName(p.provider)}
          {known && <small>{p.window === "sevenDay" ? t("weekly limit") : t("5-hour limit")}</small>}
        </span>
        <span class="forecast-use">{useLabel(p)}</span>
      </div>
      {known && (
        <span class="forecast-bar" aria-hidden="true">
          <i class="used" style={`width:${p.percent}%`} />
          <i class="next" style={`width:${expected}%`} />
        </span>
      )}
    </li>
  );
}

interface CardProps {
  depth: Depth;
  onDepth: (d: Depth) => void;
  onReplace: (from: string, to: string) => void;
  onStartAt: (at: string) => void;
  /** What "Replace" has just changed, until the person changes the line-up again. */
  swapped: string | null;
  onUndo: () => void;
  onLineup: () => void;
  onClose: () => void;
  busy: boolean;
}

/** Exists only while the forecast is on: the limits are read and computed here and nowhere else. */
export function ForecastPanel({ choice, usage, ...card }: { choice: LaunchChoice; usage: Usage | null } & CardProps) {
  const history = useForecastHistory();
  const forecast = typeof history === "string" ? null : launchForecast(history, usage, choice);
  if (forecast) return <ForecastCard forecast={forecast} {...card} />;
  return (
    <section class="forecast" aria-label={t("Launch forecast")} aria-busy={history === "loading"}>
      <header>
        <h2>{t("Launch forecast")}</h2>
        <CloseButton onClose={card.onClose} />
      </header>
      {history === "loading" ? (
        [28, 28, 28, 88].map((h, i) => <Skel key={i} h={h} r={8} />)
      ) : (
        <p class="forecast-failed" role="status">
          {t("The forecast could not be computed.")}
        </p>
      )}
    </section>
  );
}

function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" class="forecast-close" aria-label={t("Hide the forecast")} title={t("Hide the forecast")} onClick={onClose}>
      <Icon name="close" size={16} stroke={2} />
    </button>
  );
}

function ForecastCard({ forecast, depth, onDepth, onReplace, onStartAt, swapped, onUndo, onLineup, onClose, busy }: { forecast: LaunchForecast } & CardProps) {
  const f = forecast.now;
  const short = f.providers.filter((p) => p.short);
  const swaps = short.flatMap((p) => {
    const to = forecast.replacement(p.provider);
    return to ? [{ from: p.provider, to }] : [];
  });
  const note = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  // The button that was pressed is gone: keep the keyboard where the change is described.
  useEffect(() => {
    if (swapped) note.current?.focus();
  }, [swapped]);
  return (
    <section class="forecast" aria-label={t("Launch forecast")}>
      <header>
        <h2 ref={title} tabIndex={-1}>{t("Launch forecast")}</h2>
        <span class="muted">{basisLabel(f)}</span>
        <CloseButton onClose={onClose} />
      </header>
      <ul class="forecast-rows">
        {f.providers.map((p) => (
          <ProviderRow key={p.provider} p={p} />
        ))}
      </ul>
      {swapped && (
        <div class="forecast-note" ref={note} tabIndex={-1} role="status">
          <span>{t("Line-up changed. {list}", { list: swapped })}</span>
          <span class="forecast-actions">
            <button type="button" class="btn ghost small" onClick={() => (onUndo(), title.current?.focus())}>
              {t("Undo")}
            </button>
            <button type="button" class="btn ghost small" onClick={onLineup}>
              {t("Open the line-up")}
            </button>
          </span>
        </div>
      )}
      {short.length > 0 && (
        <div class="forecast-note warn" role="status">
          <span>
            {short.map((p) => (
              <span key={p.provider} class="forecast-stop">
                {stopText(p)}
              </span>
            ))}
          </span>
          {(swaps.length > 0 || f.startAt) && (
            <span class="forecast-actions">
              {swaps.map((s) => (
                <button type="button" key={s.from} class="btn ghost small" onClick={() => onReplace(s.from, s.to)}>
                  {t("Replace {name}", { name: providerName(s.from) })}
                </button>
              ))}
              {f.startAt && (
                <button type="button" class="btn small" disabled={busy} onClick={() => onStartAt(f.startAt!)}>
                  {t("Start {when}", { when: whenText(f.startAt) })}
                </button>
              )}
            </span>
          )}
        </div>
      )}
      {forecast.depths.length > 0 && (
        <div class="forecast-depths" role="group" aria-label={t("Depth")}>
          {forecast.depths.map((d) => {
            const v = verdict(d.forecast);
            return (
              <button type="button" key={d.id} aria-pressed={d.id === depth} onClick={() => onDepth(d.id)}>
                <b>{t(d.label)}</b>
                <span>{timeRange(d.forecast) ?? t("time unknown")}</span>
                <span class={v.short ? "short" : undefined}>{v.text}</span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

/** Launches put off until a limit resets: each can be cancelled until it starts. */
export function PlannedLaunches({ stamp, onStarted, onRemoved }: { /** Changes when a launch is added. */ stamp: number; onStarted: () => void; /** Its button is gone: the focus needs another place. */ onRemoved: () => void }) {
  const [items, setItems] = useState<PlannedLaunch[]>([]);
  const waiting = useRef(0);
  const load = () =>
    api.planned().then(
      (list) => {
        const now = list.filter((p) => !p.error).length;
        if (now < waiting.current) onStarted();
        waiting.current = now;
        setItems(list);
      },
      () => {},
    );
  useEffect(() => void load(), [stamp]);
  useEffect(() => {
    if (!items.some((p) => !p.error)) return;
    const timer = setInterval(() => void load(), 15_000);
    return () => clearInterval(timer);
  }, [items]);
  if (!items.length) return null;
  const remove = (p: PlannedLaunch) =>
    api.cancelPlanned(p.id).then(
      () => {
        if (!p.error) waiting.current--;
        onRemoved();
        void load();
      },
      () => void load(),
    );
  return (
    <section class="planned enter" aria-label={t("Planned launches")}>
      <h2>{t("Planned launches")}</h2>
      <ul>
        {items.map((p) => (
          <li key={p.id}>
            <span class="planned-text">
              <b title={p.question}>{p.question}</b>
              <span class={p.error ? "bad" : "muted"}>{p.error ? t("Could not start: {error}", { error: p.error }) : t("Starts {when}", { when: whenText(p.at) })}</span>
            </span>
            <button type="button" class="btn ghost small" aria-label={p.error ? t("Remove the launch: {question}", { question: p.question }) : t("Cancel the launch: {question}", { question: p.question })} onClick={() => void remove(p)}>
              {p.error ? t("Remove") : t("Cancel")}
            </button>
          </li>
        ))}
      </ul>
      {items.some((p) => !p.error) && <p class="muted">{t("If Consilium is closed then, the run starts when you open it.")}</p>}
    </section>
  );
}
