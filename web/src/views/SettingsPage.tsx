import type { ComponentChildren } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { api } from "../api";
import { host } from "../host";
import { setLang, t, useLang } from "../i18n";
import { LIMIT_COLORS, limitsOf } from "../limitRows";
import { PROVIDER_NAMES } from "../model";
import { goBack, href, navigate, parse, type SettingsSection } from "../router";
import { setThemeMode, useThemeMode, type ThemeMode } from "../theme";
import type { Meta, ProviderId, SetupStatus, Usage } from "../types";
import { Icon, type IconName } from "./icons";
import { AgentAccess, Connections, UnreadableConnections, useSessionsFolder } from "./Onboarding";
import { Skel } from "./Skeleton";
import { Seg } from "./Seg";
import { VoiceSettings } from "./VoiceSettings";
import { useVoiceStatus } from "../voice/status";

/** Literal strings so the i18n key check can see them. */
const SECTIONS: { id: SettingsSection; icon: IconName; label: () => string }[] = [
  { id: "general", icon: "sun", label: () => t("General") },
  { id: "agents", icon: "people", label: () => t("Agents") },
  { id: "voice", icon: "microphone", label: () => t("Voice input") },
  { id: "sessions", icon: "folder", label: () => t("Sessions") },
  { id: "limits", icon: "clock", label: () => t("Limits") },
  { id: "access", icon: "link", label: () => t("Calls by agents") },
];

const THEMES: { mode: ThemeMode; label: () => string }[] = [
  { mode: "light", label: () => t("Light") },
  { mode: "dark", label: () => t("Dark") },
  { mode: "system", label: () => t("Auto") },
];

/** Opens a page of the app: in the main window, or right here in a browser. */
const openPage = (path: string) => (host.openPage ? void host.openPage(path) : navigate(path));

/** All settings, by section: the settings window of the desktop app, or a page in a browser. */
export function SettingsPage({ section: first = "general", onChanged }: { section?: SettingsSection; onChanged?: () => void }) {
  useLang();
  const [section, setSection] = useState<SettingsSection>(first);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [setup, setSetup] = useState<SetupStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const voice = useVoiceStatus();
  const [checking, setChecking] = useState(false);
  const checked = useRef(false);
  const current = SECTIONS.find((s) => s.id === section)!;

  useEffect(() => setSection(first), [first]);
  useEffect(() => {
    api.meta().then(setMeta, () => {});
    api.setup().then(setSetup, (e: Error) => setError(e.message));
    return host.onNavigate?.((to) => {
      const route = parse(to);
      if (route.page === "settings") setSection(route.section ?? "general");
    });
  }, []);
  useEffect(() => {
    document.title = `${current.label()} · ${t("Settings")}`;
  });

  const merge = useCallback((next: SetupStatus) => setSetup((prev) => (prev ? { ...next, agents: prev.agents.map((a) => next.agents.find((n) => n.provider === a.provider) ?? a) } : next)), []);
  /** Something the main window shows changed too. */
  const changed = (next: SetupStatus) => {
    merge(next);
    host.settingsChanged?.();
    onChanged?.();
  };
  const check = async (only?: ProviderId[]) => {
    setChecking(true);
    try {
      merge(await api.setup({ login: true, only }));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  };
  useEffect(() => {
    if (section !== "agents" || !setup || checked.current) return;
    checked.current = true;
    void check();
  }, [section, setup]);

  return (
    <div class="settings-page">
      <aside class="settings-nav">
        {!host.openSettings && (
          <button type="button" class="settings-back" onClick={() => goBack(href({ page: "new" }))}>
            ← {t("Back to Consilium")}
          </button>
        )}
        <nav aria-label={t("Settings")}>
          {SECTIONS.filter((s) => s.id !== "voice" || voice).map((s) => (
            <button key={s.id} type="button" class="settings-tab" aria-current={s.id === section ? "page" : undefined} onClick={() => setSection(s.id)}>
              <span class="settings-tile">
                <Icon name={s.icon} size={16} />
              </span>
              {s.label()}
            </button>
          ))}
        </nav>
      </aside>
      <main class="settings-main" key={section}>
        <h1>{current.label()}</h1>
        {error && (
          <div class="error enter" role="alert">
            {error}
          </div>
        )}
        {section === "general" && <General meta={meta} />}
        {section === "limits" && <Limits />}
        {section === "agents" && setup && (
          <>
            <h2>{t("Connections")}</h2>
            {setup.unreadableConnections && <UnreadableConnections file={setup.unreadableConnections} />}
            <div class="set-card">
              <Connections agents={setup.agents} checking={checking} onCheck={(p) => check([p])} onStatus={merge} onAgent={(a) => changed({ ...setup, agents: [a], unreadableConnections: undefined })} />
            </div>
            <div class="set-foot">
              <p class="hint">{t("Agent permissions and installation open in the step-by-step setup.")}</p>
              <button type="button" class="btn ghost" onClick={() => openPage(href({ page: "welcome" }))}>
                {t("Agent settings")}
              </button>
            </div>
          </>
        )}
        {section === "sessions" && setup && <Sessions setup={setup} onChange={changed} />}
        {section === "voice" && voice && <VoiceSettings status={voice} />}
        {section === "access" && setup && <AgentAccess setup={setup} heading={false} onChange={changed} />}
      </main>
    </div>
  );
}

function Row({ label, hint, children }: { label: ComponentChildren; hint?: ComponentChildren; children?: ComponentChildren }) {
  return (
    <div class="set-row">
      <span class="col-text">
        <span>{label}</span>
        {hint && <span class="hint">{hint}</span>}
      </span>
      {children}
    </div>
  );
}

function General({ meta }: { meta: Meta | null }) {
  const mode = useThemeMode();
  const lang = useLang();
  const [atLogin, setAtLogin] = useState<boolean | "blocked" | null>(null);
  const [updatable, setUpdatable] = useState(false);
  useEffect(() => {
    void host.openAtLogin?.().then(setAtLogin, () => {});
    void host.updateState?.().then((s) => setUpdatable(!!s && !!host.checkForUpdates), () => {});
  }, []);
  return (
    <>
      <div class="set-card">
        <Row label={t("Theme")}>
          <Seg as="span" role="group" aria-label={t("Theme")}>
            {THEMES.map((x) => (
              <button key={x.mode} type="button" aria-pressed={mode === x.mode} onClick={() => setThemeMode(x.mode)}>
                {x.label()}
              </button>
            ))}
          </Seg>
        </Row>
        <Row label={t("Language")}>
          <Seg as="span" role="group" aria-label={t("Language")}>
            <button type="button" aria-pressed={lang === "uk"} onClick={() => setLang("uk")} aria-label={t("Ukrainian")}>
              UA
            </button>
            <button type="button" aria-pressed={lang === "en"} onClick={() => setLang("en")} aria-label={t("English")}>
              EN
            </button>
          </Seg>
        </Row>
        {atLogin !== null && (
          <label class="set-row">
            <span class="col-text">
              <span>{t("Open at login")}</span>
              <span class="hint">{atLogin === "blocked" ? t("Allow Consilium in System Settings → General → Login Items.") : t("For consiliums on a schedule: while there are any, Consilium keeps working after you close the window.")}</span>
            </span>
            <input class="switch" type="checkbox" role="switch" checked={atLogin !== false} onChange={(e) => void host.setOpenAtLogin?.((e.target as HTMLInputElement).checked).then(setAtLogin, () => {})} />
          </label>
        )}
      </div>
      <div class="set-card">
        <Row label={t("Participant panels")}>
          <button type="button" class="btn ghost" aria-label={`${t("Open")}: ${t("Participant panels")}`} onClick={() => openPage(href({ page: "panels" }))}>
            {t("Open")}
          </button>
        </Row>
        {meta?.devTools && (
          <Row label={t("Evaluation")}>
            <button type="button" class="btn ghost" aria-label={`${t("Open")}: ${t("Evaluation")}`} onClick={() => openPage(href({ page: "eval" }))}>
              {t("Open")}
            </button>
          </Row>
        )}
        {meta?.version && (
          <Row label={t("Version {version}", { version: meta.version })}>
            {updatable && (
              <button type="button" class="btn ghost" onClick={() => void host.checkForUpdates!()}>
                {t("Check for updates…")}
              </button>
            )}
          </Row>
        )}
      </div>
    </>
  );
}

function Sessions({ setup, onChange }: { setup: SetupStatus; onChange: (s: SetupStatus) => void }) {
  const { shown, error, change } = useSessionsFolder(setup, onChange);
  return (
    <>
      <div class="set-card">
        <Row label={t("Sessions folder")} hint={shown}>
          {host.revealSessionsDir && (
            <button type="button" class="btn ghost" onClick={() => void host.revealSessionsDir!()}>
              {t("Show in Finder")}
            </button>
          )}
          {change && (
            <button type="button" class="btn ghost" onClick={() => void change()}>
              {t("Change…")}
            </button>
          )}
        </Row>
      </div>
      {error && (
        <div class="error" role="alert">
          {error}
        </div>
      )}
      <p class="hint">{setup.sessionsDirChangeable ? t("Each consilium is a separate folder with the transcript, the report and copies of the materials.") : t("The folder was set when the server started (option -o).")}</p>
    </>
  );
}

function Limits() {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const load = () => void api.usage().then(setUsage, () => {}).finally(() => setReady(true));
    load();
    const timer = setInterval(() => document.visibilityState === "visible" && load(), 5 * 60_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <>
      <h2>{t("Subscription limits")}</h2>
      <div class="set-card">
        {limitsOf(usage).map((l) => (
          <div class="set-row set-limit" key={l.provider}>
            <span class="col-text">
              <span>
                <i class="seat-dot" style={`background:${LIMIT_COLORS[l.provider]}`} /> {PROVIDER_NAMES[l.provider]}
              </span>
              {ready && <span class="hint">{l.details}</span>}
            </span>
            {ready ? (
              <span class={`meter${l.percent === null ? " unknown" : ""}`} role="meter" aria-valuenow={l.percent ?? 0} aria-valuemin={0} aria-valuemax={100} aria-label={l.note}>
                {l.percent !== null && <div style={`width:${Math.min(100, l.percent)}%;background:${LIMIT_COLORS[l.provider]}`} />}
              </span>
            ) : (
              <Skel class="meter" w="auto" h={7} />
            )}
            <span class="val">{!ready ? <Skel w={60} h={12} /> : l.percent === null ? t("n/a") : `${l.percent}% · ${l.window}`}</span>
          </div>
        ))}
      </div>
    </>
  );
}
