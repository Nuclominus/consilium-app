import { createPortal } from "preact/compat";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { allowed, clampDay, dayForKey, formatDay, hasMonth, monthOf, monthTitle, monthWeeks, parseDay, placeCalendar, toggled, weekdayNames, yearsFor, type DayLimits, type Opened } from "../calendar";
import { addMonths, dayOf, dayStart, isDay, type Day } from "../decisions";
import { locale, t } from "../i18n";
import { Icon } from "./icons";

interface Props extends DayLimits {
  value: string;
  label: string;
  invalid?: boolean;
  /** Gets "" while the typed text is not a date. */
  onChange: (day: string) => void;
}

/**
 * A date typed by hand or picked in a calendar. The system picker of Electron speaks the system's
 * language and opens only from its small icon; this one follows the app and opens from the whole field.
 */
export function DateField({ value, label, invalid, min, max, onChange }: Props) {
  const limits = { min, max };
  const [opened, setOpened] = useState<Opened>(null);
  const [text, setText] = useState(() => formatDay(value, locale()));
  const field = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [toGrid, setToGrid] = useState(0);

  useEffect(() => {
    if (value && parseDay(text, locale()) !== value) setText(formatDay(value, locale()));
  }, [value]);

  const close = () => {
    const back = opened === "button" ? button.current : input.current;
    if (pop.current?.contains(document.activeElement)) back?.focus();
    setOpened(null);
  };

  useEffect(() => {
    if (!opened) return;
    const inside = (n: Node) => !!pop.current?.contains(n) || !!field.current?.contains(n);
    const onDown = (e: PointerEvent) => {
      if (inside(e.target as Node)) return;
      // A click beside the dialog closes the calendar first, not the dialog with it.
      if ((e.target as Element).matches?.(".modal-back")) e.stopPropagation();
      setOpened(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      close();
    };
    const onMove = (e: Event) => {
      if (!(e.target instanceof Node) || !inside(e.target)) setOpened(null);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    addEventListener("scroll", onMove, true);
    addEventListener("resize", onMove);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      removeEventListener("scroll", onMove, true);
      removeEventListener("resize", onMove);
    };
  }, [opened]);

  const type = (e: Event) => {
    const next = (e.target as HTMLInputElement).value;
    setText(next);
    onChange(parseDay(next, locale()) ?? "");
  };
  const pick = (day: Day) => {
    setText(formatDay(day, locale()));
    onChange(day);
    close();
  };

  return (
    <div class="date-field" ref={field}>
      <input
        ref={input}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={text}
        aria-label={label}
        aria-invalid={invalid || !isDay(value)}
        placeholder={t("mm/dd/yyyy")}
        onInput={type}
        onBlur={() => isDay(value) && setText(formatDay(value, locale()))}
        onClick={() => {
          setToGrid(0);
          setOpened(toggled(opened, "field"));
        }}
        onKeyDown={(e) => {
          if (e.key === "Tab" && !e.shiftKey) setOpened(null);
          if (e.key !== "ArrowDown") return;
          e.preventDefault();
          setOpened("field");
          setToGrid((n) => n + 1);
        }}
      />
      <button
        ref={button}
        type="button"
        class="side-icon"
        aria-label={t("{label}: open the calendar", { label })}
        aria-haspopup="dialog"
        aria-expanded={!!opened}
        onClick={() => {
          setToGrid((n) => n + 1);
          setOpened(toggled(opened, "button"));
        }}
      >
        <Icon name="calendar" size={18} />
      </button>
      {opened && createPortal(<Calendar box={pop} anchor={field.current!} value={isDay(value) ? value : null} label={label} limits={limits} toGrid={toGrid} onPick={pick} />, document.body)}
    </div>
  );
}

interface CalendarProps {
  box: { current: HTMLDivElement | null };
  anchor: HTMLElement;
  value: Day | null;
  label: string;
  limits: DayLimits;
  /** Grows each time the focus should move from the field into the days. */
  toGrid: number;
  onPick: (day: Day) => void;
}

function Calendar({ box, anchor, value, label, limits, toGrid, onPick }: CalendarProps) {
  const today = dayOf(new Date());
  const [day, setDay] = useState<Day>(() => clampDay(value ?? today, limits));
  const [years, setYears] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const focusDay = useRef(false);
  const seen = useRef(0);
  const lang = locale();
  const focusOn = (selector: string) => box.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = box.current!;
    setPos(placeCalendar(r, { w, h }, { w: innerWidth, h: innerHeight }));
  }, []);

  useEffect(() => {
    if (value) setDay(clampDay(value, limits));
  }, [value]);

  // Focus works only once the calendar is placed and visible.
  useEffect(() => {
    if (!pos) return;
    if (toGrid > seen.current) focusDay.current = true;
    seen.current = toGrid;
    if (!focusDay.current) return;
    focusDay.current = false;
    focusOn('[role="gridcell"][tabindex="0"]');
  }, [pos, day, toGrid, years]);

  useEffect(() => {
    if (!years) return;
    const el = box.current?.querySelector<HTMLElement>('.cal-years [aria-pressed="true"]');
    if (!el) return;
    el.parentElement!.scrollTop = el.offsetTop - el.parentElement!.clientHeight / 2 + el.offsetHeight / 2;
    el.focus({ preventScroll: true });
  }, [years]);

  const step = (n: number) => setDay(clampDay(addMonths(day, n), limits));
  const pickYear = (y: number) => {
    setDay(clampDay(addMonths(day, (y - dayStart(day).getFullYear()) * 12), limits));
    focusDay.current = true;
    setYears(false);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Tab") {
      const stops = [...box.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")].filter((b) => b.tabIndex >= 0);
      const at = stops.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      stops[(at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus({ preventScroll: true });
      return;
    }
    if ((e.target as HTMLElement).getAttribute("role") !== "gridcell") return;
    const next = dayForKey(day, e.key, e.shiftKey, limits);
    if (!next) return;
    e.preventDefault();
    if (next === day) return;
    focusDay.current = true;
    setDay(next);
  };

  const cell = (it: Day | null, i: number) =>
    it ? (
      <button
        key={it}
        type="button"
        role="gridcell"
        class="cal-day"
        disabled={!allowed(it, limits)}
        tabIndex={it === day ? 0 : -1}
        aria-selected={it === value}
        aria-current={it === today ? "date" : undefined}
        aria-label={dayStart(it).toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
        onClick={() => onPick(it)}
      >
        {dayStart(it).getDate()}
      </button>
    ) : (
      <span key={i} role="gridcell" />
    );

  return (
    <div ref={box} class="calendar" role="dialog" aria-label={label} style={pos ? { left: `${pos.left}px`, top: `${pos.top}px` } : { visibility: "hidden" }} onKeyDown={onKey}>
      <span class="sr-only" aria-live="polite">
        {monthTitle(day, lang)}
      </span>
      <div class="cal-head">
        <button type="button" class="cal-title" aria-expanded={years} aria-label={t("{month}: choose the year", { month: monthTitle(day, lang) })} onClick={() => setYears(!years)}>
          <span>{monthTitle(day, lang)}</span>
          <Icon name="chevronDown" size={14} stroke={2.2} />
        </button>
        {!years && (
          <>
            <button type="button" class="side-icon cal-prev" aria-label={t("Previous month")} disabled={!hasMonth(day, -1, limits)} onClick={() => step(-1)}>
              <Icon name="chevronRight" size={18} />
            </button>
            <button type="button" class="side-icon" aria-label={t("Next month")} disabled={!hasMonth(day, 1, limits)} onClick={() => step(1)}>
              <Icon name="chevronRight" size={18} />
            </button>
          </>
        )}
      </div>
      {years ? (
        <div class="cal-years" role="group" aria-label={t("Year")}>
          {yearsFor(day, today, limits).map((y) => (
            <button key={y} type="button" aria-pressed={y === dayStart(day).getFullYear()} onClick={() => pickYear(y)}>
              {y}
            </button>
          ))}
        </div>
      ) : (
        <div class="cal-grid" role="grid" aria-label={monthTitle(day, lang)}>
          <div role="row" class="cal-week">
            {weekdayNames(lang).map((n) => (
              <span key={n.long} role="columnheader" aria-label={n.long}>
                {n.short}
              </span>
            ))}
          </div>
          {monthWeeks(day).map((week, i) => (
            <div key={`${monthOf(day)}-${i}`} role="row" class="cal-week">
              {week.map(cell)}
            </div>
          ))}
        </div>
      )}
      <div class="cal-foot">
        {allowed(today, limits) && (
          <button type="button" class="link-btn" onClick={() => onPick(today)}>
            {t("Today")}
          </button>
        )}
      </div>
    </div>
  );
}
