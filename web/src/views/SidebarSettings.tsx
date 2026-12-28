import { host } from "../host";
import { t } from "../i18n";
import { LIMIT_COLORS, type Limit } from "../limitRows";
import { href, navigate } from "../router";
import { Icon } from "./icons";
import { Skel } from "./Skeleton";

/** A small ring per provider: how much of its subscription limit is spent. */
function Ring({ l }: { l: Limit }) {
  const r = 7.25;
  const c = 2 * Math.PI * r;
  const p = l.percent === null ? 0 : Math.min(100, l.percent);
  return (
    <svg class="limit-ring" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="9" cy="9" r={r} fill="none" stroke={p > 0 ? LIMIT_COLORS[l.provider] : "var(--line-2)"} stroke-opacity={p > 0 ? 0.28 : 1} stroke-width="2.75" />
      {p > 0 && <circle cx="9" cy="9" r={r} fill="none" stroke={LIMIT_COLORS[l.provider]} stroke-width="2.75" stroke-dasharray={`${(c * p) / 100} ${c}`} transform="rotate(-90 9 9)" />}
    </svg>
  );
}

/** The settings have a window of their own; without the desktop app they are a page. */
export function openSettings(section?: string): void {
  if (host.openSettings) void host.openSettings(section);
  else navigate(href({ page: "settings" }));
}

/** The sidebar's one settings entry, with the subscription limits as rings (or bars in the rail). */
export function SidebarSettings({ limits, loading, rail }: { limits: Limit[]; loading: boolean; rail: boolean }) {
  const summary = limits.map((l) => l.note).join("\n");
  const label = `${t("Settings")}. ${t("Subscription limits")}: ${limits.map((l) => l.note).join(". ")}`;
  if (rail)
    return (
      <button type="button" class="rail-btn rail-bars" aria-label={label} title={summary} onClick={() => openSettings()}>
        {limits.map((l) => (
          <span
            key={l.provider}
            style={`height:${l.percent === null ? 3 : Math.max(3, Math.round((l.percent / 100) * 18))}px;background:${l.percent === null ? "var(--line-2)" : LIMIT_COLORS[l.provider]}`}
          />
        ))}
      </button>
    );
  return (
    <button type="button" class="side-link side-settings" aria-label={label} title={summary} onClick={() => openSettings()}>
      <Icon name="settings" />
      <span class="grow">{t("Settings")}</span>
      <span class="limit-rings">{limits.map((l) => (loading ? <Skel key={l.provider} w={18} h={18} r={9} /> : <Ring key={l.provider} l={l} />))}</span>
    </button>
  );
}
