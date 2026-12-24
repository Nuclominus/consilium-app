import { createPortal } from "preact/compat";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { host } from "../host";
import { PROVIDER_NAMES } from "../model";
import { setThemeMode, useThemeMode, type ThemeMode } from "../theme";
import { setLang, t, useLang } from "../i18n";
import { Icon } from "./icons";
import { Skel } from "./Skeleton";

export interface Limit {
  provider: string;
  percent: number | null;
  window: string;
  note: string;
}

export const LIMIT_COLORS: Record<string, string> = { claude: "var(--seat-1)", gemini: "var(--seat-2)", gpt: "var(--seat-3)" };

/** A small ring per provider: how much of its subscription limit is spent. */
function Ring({ l }: { l: Limit }) {
  const r = 6.5;
  const c = 2 * Math.PI * r;
  const p = l.percent === null ? 0 : Math.min(100, l.percent);
  return (
    <svg class="limit-ring" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r={r} fill="none" stroke="var(--line-2)" stroke-width="2.4" />
      {p > 0 && (
        <circle
          cx="8"
          cy="8"
          r={r}
          fill="none"
          stroke={LIMIT_COLORS[l.provider]}
          stroke-width="2.4"
          stroke-linecap="round"
          stroke-dasharray={`${(c * p) / 100} ${c}`}
          transform="rotate(-90 8 8)"
        />
      )}
    </svg>
  );
}

/** Literal strings so the i18n key check can see them. */
const THEMES: { mode: ThemeMode; label: () => string }[] = [
  { mode: "light", label: () => t("Light") },
  { mode: "dark", label: () => t("Dark") },
  { mode: "system", label: () => t("Auto") },
];

/**
 * The sidebar's one settings entry: subscription limits, theme, language and agent settings
 * behind a single row (or the rail's limit bars). The menu lives in <body>, since the sidebar
 * clips what is inside it, and opens above the row or beside the rail.
 */
export function SidebarSettings({ version, devTools, limits, loading, rail, onExpand }: { version?: string; devTools?: boolean; limits: Limit[]; loading: boolean; rail: boolean; onExpand?: () => void }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; bottom: number; width: number } | null>(null);
  const mode = useThemeMode();
  const lang = useLang();
  const [atLogin, setAtLogin] = useState<boolean | "blocked" | null>(null);
  useEffect(() => {
    if (open) void host.openAtLogin?.().then(setAtLogin, () => {});
  }, [open]);
  const summary = limits.map((l) => l.note).join("\n");

  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    setPos(rail ? { left: r.right + 10, bottom: innerHeight - r.bottom, width: 280 } : { left: r.left, bottom: innerHeight - r.top + 6, width: Math.max(r.width, 260) });
  }, [open, rail]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const n = e.target as Node;
      if (!menu.current?.contains(n) && !btn.current?.contains(n)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      btn.current?.focus();
    };
    const onResize = () => setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
      removeEventListener("resize", onResize);
    };
  }, [open]);

  const rings = loading ? (
    <span class="limit-rings" aria-hidden="true">
      {limits.map((l) => (
        <Skel key={l.provider} w={16} h={16} r={8} />
      ))}
    </span>
  ) : (
    <span class="limit-rings">
      {limits.map((l) => (
        <Ring key={l.provider} l={l} />
      ))}
    </span>
  );

  return (
    <>
      {rail ? (
        <button
          ref={btn}
          type="button"
          class="rail-btn rail-bars"
          aria-label={`${t("Settings")}. ${t("Subscription limits")}: ${limits.map((l) => l.note).join(". ")}`}
          title={summary}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {limits.map((l) => (
            <span
              key={l.provider}
              style={`height:${l.percent === null ? 3 : Math.max(3, Math.round((l.percent / 100) * 18))}px;background:${l.percent === null ? "var(--line-2)" : LIMIT_COLORS[l.provider]}`}
            />
          ))}
        </button>
      ) : (
        <button ref={btn} type="button" class="side-link side-settings" aria-haspopup="menu" aria-expanded={open} title={summary} onClick={() => setOpen((v) => !v)}>
          <Icon name="settings" />
          <span class="grow">{t("Settings")}</span>
          {rings}
        </button>
      )}
      {open &&
        createPortal(
          <div
            ref={menu}
            class="menu up settings-menu"
            role="menu"
            aria-label={t("Settings")}
            style={pos ? `position:fixed;left:${pos.left}px;bottom:${pos.bottom}px;width:${pos.width}px;view-transition-name:settings-menu` : "position:fixed;visibility:hidden"}
          >
            <div class="menu-label">{t("Subscription limits")}</div>
            {limits.map((l) => (
              <div class="limit-row settings-limit" key={l.provider} title={l.note}>
                <span class="name">{PROVIDER_NAMES[l.provider]}</span>
                {loading ? (
                  <Skel class="meter" w="auto" h={5} />
                ) : (
                  <span class={`meter${l.percent === null ? " unknown" : ""}`} role="meter" aria-valuenow={l.percent ?? 0} aria-valuemin={0} aria-valuemax={100} aria-label={l.note}>
                    {l.percent !== null && <div style={`width:${Math.min(100, l.percent)}%;background:${LIMIT_COLORS[l.provider]}`} />}
                  </span>
                )}
                <span class="val">{loading ? <Skel w={44} h={10} /> : l.percent === null ? t("n/a") : `${l.percent}% · ${l.window}`}</span>
              </div>
            ))}
            <div class="menu-sep" />
            <div class="menu-row">
              <span class="settings-row-label">
                <Icon name={mode === "dark" ? "moon" : mode === "light" ? "sun" : "monitor"} size={16} />
                {t("Theme")}
              </span>
              <span class="seg seg-sm" role="group" aria-label={t("Theme")}>
                {THEMES.map((x) => (
                  <button key={x.mode} type="button" aria-pressed={mode === x.mode} onClick={() => setThemeMode(x.mode)}>
                    {x.label()}
                  </button>
                ))}
              </span>
            </div>
            <div class="menu-row">
              <span class="settings-row-label">
                <Icon name="globe" size={16} />
                {t("Language")}
              </span>
              <span class="seg seg-sm" role="group" aria-label={t("Language")}>
                <button type="button" aria-pressed={lang === "uk"} onClick={() => setLang("uk")} aria-label={t("Ukrainian")}>
                  UA
                </button>
                <button type="button" aria-pressed={lang === "en"} onClick={() => setLang("en")} aria-label={t("English")}>
                  EN
                </button>
              </span>
            </div>
            {atLogin !== null && (
              <label class="menu-row at-login enter">
                <span class="settings-row-label">
                  <Icon name="repeat" size={16} />
                  <span class="col-text">
                    <span>{t("Open at login")}</span>
                    <span class="hint">{atLogin === "blocked" ? t("Allow Consilium in System Settings → General → Login Items.") : t("For consiliums on a schedule: while there are any, Consilium keeps working after you close the window.")}</span>
                  </span>
                </span>
                <input class="switch" type="checkbox" role="switch" checked={atLogin !== false} onChange={(e) => void host.setOpenAtLogin?.((e.target as HTMLInputElement).checked).then(setAtLogin, () => {})} />
              </label>
            )}
            <div class="menu-sep" />
            <a class="menu-item" role="menuitem" href="/welcome" onClick={() => setOpen(false)}>
              <Icon name="settings" size={16} />
              <span class="grow">{t("Agent settings")}</span>
              <Icon name="chevronRight" size={14} stroke={2} />
            </a>
            <a class="menu-item" role="menuitem" href="/panels" onClick={() => setOpen(false)}>
              <Icon name="panels" size={16} />
              <span class="grow">{t("Participant panels")}</span>
              <Icon name="chevronRight" size={14} stroke={2} />
            </a>
            {devTools && (
              <a class="menu-item" role="menuitem" href="/eval" onClick={() => setOpen(false)}>
                <Icon name="check" size={16} />
                <span class="grow">{t("Evaluation")}</span>
                <Icon name="chevronRight" size={14} stroke={2} />
              </a>
            )}
            {rail && onExpand && (
              <button type="button" class="menu-item" role="menuitem" onClick={() => (setOpen(false), onExpand())}>
                <Icon name="sidebar" size={16} />
                <span class="grow">{t("Expand sidebar")}</span>
              </button>
            )}
            {version && (
              <>
                <div class="menu-sep" />
                <div class="menu-note settings-version">{t("Version {version}", { version })}</div>
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
