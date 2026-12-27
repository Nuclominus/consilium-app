import { useEffect, useRef, useState } from "preact/hooks";
import { SEAT_COLOR_COUNT } from "../../../src/session/seat-colors";
import { t } from "../i18n";
import { ROLE_ICONS, type RoleIconName } from "../roleIcons";

export interface TableSeat {
  id: string;
  color: number;
  icon: RoleIconName;
  /** "Analyst 1 · Claude". */
  label: string;
}

/** The middle of each bubble's gradient, for the ring that blends from seat to seat. */
const RGB = [
  [69, 118, 218],
  [182, 86, 30],
  [127, 84, 190],
  [193, 71, 130],
  [75, 138, 52],
  [35, 135, 171],
  [159, 113, 18],
  [194, 71, 67],
] as const;
const SEGMENTS = 96;
const C = 110;
const R = 76;
const BUBBLE = 60;

type Spring = [now: number, speed: number, target: number];
interface Node {
  el: HTMLElement;
  color: number;
  icon: RoleIconName;
  angle: Spring;
  radius: Spring;
  scale: Spring;
  wait: number;
  gone: boolean;
}

const rad = (a: number) => (a * Math.PI) / 180;
const at = (a: number, r: number): [number, number] => [C + r * Math.cos(rad(a)), C + r * Math.sin(rad(a))];
/** The angle equal to `to` that is the shortest way from `from`. */
const near = (from: number, to: number) => from + ((((to - from + 540) % 360) + 360) % 360) - 180;
const sizeFor = (n: number) => (n > 8 ? 0.62 : n > 6 ? 0.8 : n > 4 ? 0.9 : 1);
const iconSvg = (n: RoleIconName) => `<svg width="31" height="31" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ROLE_ICONS[n]}</svg>`;
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The logo as a live round table: a bubble for every seat, moved by springs when the line-up changes.
 * Frames are drawn only while something moves.
 */
export function RoundTable({ seats, panel, size = 168, onSeat, hot, onHot }: { seats: TableSeat[]; panel: string; size?: number; onSeat?: (id: string) => void; hot?: string | null; onHot?: (id: string | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const arc = useRef<SVGGElement>(null);
  const pulse = useRef<SVGCircleElement>(null);
  const nodes = useRef(new Map<string, Node>());
  const frame = useRef(0);
  const last = useRef(0);
  const shownPanel = useRef<string | null>(null);
  const calls = useRef({ onSeat, onHot });
  calls.current = { onSeat, onHot };
  const [own, setOwn] = useState<string | null>(null);
  const lit = own ?? hot ?? null;

  const draw = () => {
    const all = [...nodes.current.values()];
    [...(arc.current?.children ?? [])].forEach((p, i) => {
      const a = ((i + 0.5) * 360) / SEGMENTS;
      let sum = 0;
      const c = [0, 0, 0];
      for (const n of all) {
        const off = near(a, n.angle[0]) - a;
        const w = Math.max(0, n.scale[0]) * Math.exp(-(off * off) / 1800) + 1e-9;
        sum += w;
        RGB[n.color % SEAT_COLOR_COUNT]!.forEach((v, j) => (c[j]! += v * w));
      }
      p.setAttribute("stroke", `rgb(${c.map((v) => Math.round(v / (sum || 1))).join(" ")})`);
    });
    for (const n of all) {
      const [x, y] = at(n.angle[0], R * n.radius[0]);
      n.el.style.transform = `translate(${x - BUBBLE / 2}px, ${y - BUBBLE / 2}px) scale(${Math.max(0, n.scale[0])})`;
    }
  };
  const step = (time: number) => {
    const dt = Math.min(0.032, (time - last.current) / 1000 || 0.016);
    last.current = time;
    let busy = false;
    for (const [id, n] of nodes.current) {
      if (n.wait > 0) {
        n.wait -= dt;
        busy = true;
        continue;
      }
      for (const s of [n.angle, n.radius, n.scale]) {
        const unit = s === n.angle ? 0.05 : 0.002;
        s[1] += ((s[2] - s[0]) * 170 - s[1] * (n.gone ? 26 : 19)) * dt;
        s[0] += s[1] * dt;
        if (Math.abs(s[2] - s[0]) > unit || Math.abs(s[1]) > unit * 8) busy = true;
        else {
          s[0] = s[2];
          s[1] = 0;
        }
      }
      if (n.gone && n.scale[0] < 0.03) {
        n.el.remove();
        nodes.current.delete(id);
        busy = true;
      }
    }
    draw();
    frame.current = busy ? requestAnimationFrame(step) : 0;
  };
  const jump = () => {
    for (const [id, n] of nodes.current) {
      if (n.gone) {
        n.el.remove();
        nodes.current.delete(id);
      }
      n.wait = 0;
      for (const s of [n.angle, n.radius, n.scale]) {
        s[0] = s[2];
        s[1] = 0;
      }
    }
    draw();
  };

  const key = JSON.stringify(seats);
  useEffect(() => {
    if (!box.current) return;
    const first = shownPanel.current === null;
    const swap = first || shownPanel.current !== panel;
    shownPanel.current = panel;
    const size = sizeFor(seats.length);
    let moved = swap || seats.length !== [...nodes.current.values()].filter((n) => !n.gone).length;
    // A panel swap may reuse a seat's id for someone else: that seat leaves too.
    for (const [id, n] of [...nodes.current]) {
      const s = seats.find((x) => x.id === id);
      if (n.gone || (s && s.color === n.color)) continue;
      nodes.current.delete(id);
      nodes.current.set(`${id}/${performance.now()}`, n);
      n.gone = true;
      n.scale[2] = 0;
      n.radius[2] = swap ? 0 : 1.4;
      n.el.setAttribute("aria-hidden", "true");
      (n.el as HTMLButtonElement).disabled = true;
      moved = true;
    }
    seats.forEach((s, i) => {
      const angle = -90 + (i * 360) / seats.length;
      let n = nodes.current.get(s.id);
      if (!n) {
        const el = document.createElement("button");
        el.type = "button";
        el.className = "table-seat";
        el.style.background = `var(--seat-${s.color + 1}-bg)`;
        el.innerHTML = iconSvg(s.icon);
        const show = (on: boolean) => () => {
          setOwn(on ? s.id : null);
          calls.current.onHot?.(on ? s.id : null);
        };
        el.onmouseenter = el.onfocus = show(true);
        el.onmouseleave = el.onblur = show(false);
        el.onclick = () => calls.current.onSeat?.(s.id);
        n = { el, color: s.color, icon: s.icon, angle: [angle - (swap ? 70 : 0), 0, angle], radius: [swap ? 0 : 1.7, 0, 1], scale: [0, 0, size], wait: swap ? 0.12 + i * 0.05 : 0, gone: false };
        nodes.current.set(s.id, n);
        box.current!.append(el);
      }
      n.angle[2] = near(n.angle[0], angle);
      n.scale[2] = size;
      n.el.setAttribute("aria-label", s.label);
      if (n.icon === s.icon) return;
      n.icon = s.icon;
      const put = () => (n.el.innerHTML = iconSvg(n.icon));
      const old = n.el.firstElementChild;
      if (still() || !old) return put();
      old.animate([{ transform: "none", opacity: 1 }, { transform: "scale(.2) rotate(70deg)", opacity: 0 }], { duration: 150, easing: "ease-in" }).onfinish = () => {
        put();
        n.el.firstElementChild!.animate([{ transform: "scale(.2) rotate(-70deg)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 280, easing: "cubic-bezier(.2, 1.5, .4, 1)" });
      };
    });
    // Tab goes round the table in its order.
    for (const s of seats) box.current.append(nodes.current.get(s.id)!.el);
    if (still() || first) return jump();
    if (!moved) return draw();
    pulse.current?.animate([{ r: "45px", opacity: 0.7 }, { r: "100px", opacity: 0 }], { duration: 800, easing: "ease-out" });
    if (!frame.current) {
      last.current = performance.now();
      frame.current = requestAnimationFrame(step);
    }
  }, [key, panel]);
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      for (const n of nodes.current.values()) n.el.remove();
    },
    [],
  );
  useEffect(() => {
    for (const [id, n] of nodes.current) n.el.classList.toggle("hot", id === lit);
  }, [lit, key]);

  const seat = seats.find((s) => s.id === lit);
  const [x, y] = seat ? at(-90 + (seats.indexOf(seat) * 360) / seats.length, R) : [0, 0];
  const right = x > C - 11;
  return (
    <div class="round-table" style={`--size:${size}px`} role="group" aria-label={t("Participants at the table")}>
      <div class="round-table-in" ref={box}>
        <svg viewBox="0 0 220 220" aria-hidden="true">
          <defs>
            <radialGradient id="table-top" cx="38%" cy="28%" r="85%">
              <stop stop-color="#2a8f97" />
              <stop offset=".55" stop-color="#155066" />
              <stop offset="1" stop-color="#12324f" />
            </radialGradient>
          </defs>
          <g ref={arc} fill="none" stroke-width="4">
            {Array.from({ length: SEGMENTS }, (_, i) => {
              const [x1, y1] = at((i * 360) / SEGMENTS, R);
              const [x2, y2] = at(((i + 1) * 360) / SEGMENTS + 0.6, R);
              return <path key={i} d={`M${x1} ${y1}A${R} ${R} 0 0 1 ${x2} ${y2}`} />;
            })}
          </g>
          <circle ref={pulse} cx="110" cy="110" r="45" fill="none" stroke="#5fd4c4" stroke-width="2" opacity="0" />
          <circle cx="110" cy="110" r="42.5" fill="url(#table-top)" />
          <circle cx="110" cy="110" r="41.5" fill="none" stroke="#fff" stroke-opacity=".22" />
          <circle cx="110" cy="110" r="20.5" fill="none" stroke="#8ff0e2" stroke-opacity=".45" />
          <circle cx="110" cy="110" r="11" fill="#8ff0e2" />
        </svg>
      </div>
      {seat && (
        <span class="table-tip" aria-hidden="true" style={`top:${(y / 220) * 100}%;${right ? "left" : "right"}:${((right ? x : 220 - x) / 220) * 100}%`}>
          {seat.label}
        </span>
      )}
    </div>
  );
}

