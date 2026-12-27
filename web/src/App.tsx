import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { api } from "./api";
import { newDraft, startWithPanel } from "./draft";
import { host } from "./host";
import { canGoBack, navigate, onLinkClick, useRoute } from "./router";
import { readSetting, saveSetting } from "./viewSettings";
import { useCurrentSpace } from "./spaces";
import { withTransition } from "./motion";
import { dueFirst } from "./decisions";
import { chatTitle } from "./model";
import { isLive, type Decision, type Meta, type SeriesSummary, type SessionSummary, type Space, type SpacesInfo, type Usage } from "./types";
import { Back } from "./views/Back";
import { Sidebar } from "./views/Sidebar";
import { DecisionsPage } from "./views/DecisionsPage";
import { useContextItems } from "./views/ContextPicker";
import { HomePage } from "./views/HomePage";
import { PanelsPage } from "./views/PanelsPage";
import { SearchPage } from "./views/SearchPage";
import { SeriesPage } from "./views/SeriesPage";
import { SessionPage } from "./views/SessionPage";
import { DossierPage } from "./views/DossierPage";
import { EvalPage } from "./views/EvalPage";
import { forgetModels } from "./views/ModelSelect";
import { SettingsPage } from "./views/SettingsPage";
import { Onboarding } from "./views/Onboarding";
import { SpaceSettings } from "./views/SpaceSettings";
import { t, useLang } from "./i18n";

const SIDEBAR_KEY = "consilium-sidebar";

/** How often idle limits are re-read; GPT and Gemini are asked live each time. */
const USAGE_REFRESH_MS = 3 * 60_000;

export function App() {
  // Every view reads the language through t(); re-rendering from the root on a switch updates them all.
  const lang = useLang();
  const route = useRoute();
  const [meta, setMeta] = useState<Meta | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [series, setSeries] = useState<SeriesSummary[]>([]);
  const [decisions, setDecisions] = useState<Decision[] | null>(null);
  const [decisionsError, setDecisionsError] = useState<string | null>(null);
  const loadDecisions = useCallback(
    () =>
      api.decisions().then(
        (l) => (setDecisions(l), setDecisionsError(null)),
        (e: Error) => setDecisionsError(e.message),
      ),
    [],
  );
  /** Until the first answers arrive the sidebar and the home screen show placeholders, not empty states. */
  const [sessionsReady, setSessionsReady] = useState(false);
  const [spacesReady, setSpacesReady] = useState(false);
  const [usageReady, setUsageReady] = useState(false);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [spacesInfo, setSpacesInfo] = useState<SpacesInfo>({ spaces: [], budgets: [160, 320, 512, 1024, 2048], assetLimits: { files: 20, fileMb: 20, totalMb: 100 } });
  const [spaceId, setSpaceId] = useCurrentSpace();
  /** The settings window: a space, "new" to add one, or closed. */
  const [settings, setSettings] = useState<Space | "new" | null>(null);
  /** "New question with this report" from a session's menu: the home screen starts with it attached. */
  const [followUp, setFollowUp] = useState<SessionSummary | null>(null);
  /** The home screen's unsent question and its files: they outlive a visit to another page. */
  const [draft] = useState(newDraft);
  const context = useContextItems();
  const spaces = spacesInfo.spaces;
  const space = spaces.find((s) => s.id === spaceId) ?? null;
  const loadSpaces = useCallback(() => api.spaces().then(setSpacesInfo, () => {}).finally(() => setSpacesReady(true)), []);
  const [collapsed, setCollapsed] = useState(() => readSetting(SIDEBAR_KEY) === "rail");
  const collapse = (v: boolean) => {
    setCollapsed(v);
    saveSetting(SIDEBAR_KEY, v ? "rail" : "open");
  };

  const refresh = useCallback(() => {
    // Together: a run must not show among the recent chats before its series does.
    void Promise.all([api.sessions().catch(() => null), api.series().catch(() => null)]).then(([list, repeated]) => {
      if (repeated) setSeries(repeated);
      if (list) setSessions(list);
      setSessionsReady(true);
    });
    void loadDecisions();
    api.usage().then(setUsage, () => {}).finally(() => setUsageReady(true));
  }, []);

  useEffect(() => {
    if (route.page === "eval" && meta && !meta.devTools) navigate("/", { replace: true });
  }, [route.page, meta]);

  useEffect(() => {
    api.meta().then(setMeta, (e: Error) => setMetaError(e.message));
    void loadSpaces();
    refresh();
  }, [refresh]);

  // First run: show the setup steps once, from the start screen.
  const askedSetup = useRef(false);
  useEffect(() => {
    if (askedSetup.current) return;
    askedSetup.current = true;
    void api.setup().then((s) => {
      if (!s.onboarded && location.pathname === "/") navigate("/welcome", { replace: true });
    }, () => {});
  }, []);

  // The desktop app sends the page elsewhere, e.g. to a report when its notification is clicked.
  useEffect(
    () =>
      host.onNavigate?.((to) => {
        refresh();
        navigate(to);
      }),
    [refresh],
  );

  // An agent started a consilium or added a space over MCP: show it now, not at the next poll.
  useEffect(
    () =>
      host.onSessionsChanged?.(() => {
        refresh();
        void loadSpaces();
      }),
    [refresh, loadSpaces],
  );

  useEffect(
    () =>
      host.onSettingsChanged?.(() => {
        forgetModels();
        refresh();
        void api.meta().then(setMeta, () => {});
      }),
    [refresh],
  );

  // Limits change while the app sits idle: re-read them every few minutes and on return to the window.
  useEffect(() => {
    let last = Date.now();
    const reload = () => {
      // Focus and visibility fire together; GPT and Gemini are asked live, so not twice.
      if (document.visibilityState !== "visible" || Date.now() - last < 20_000) return;
      last = Date.now();
      api.usage().then(setUsage, () => {});
      // A review day may have come meanwhile.
      void loadDecisions();
    };
    const timer = setInterval(reload, USAGE_REFRESH_MS);
    window.addEventListener("focus", reload);
    document.addEventListener("visibilitychange", reload);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", reload);
      document.removeEventListener("visibilitychange", reload);
    };
  }, []);

  // Keep the list fresh while something runs.
  useEffect(() => {
    if (!sessions.some((s) => isLive(s.status))) return;
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [sessions, refresh]);

  useEffect(() => {
    const current = route.page === "session" ? sessions.find((s) => s.id === route.id) : undefined;
    document.title = route.page === "welcome" || route.page === "settings" ? `${t("Consilium")} · ${t("settings")}` : route.page === "eval" ? `${t("Evaluation")} · ${t("Consilium")}` : route.page === "new" ? t("Consilium") : route.page === "panels" ? `${t("Participant panels")} · ${t("Consilium")}` : route.page === "search" ? `${t("Search reports")} · ${t("Consilium")}` : route.page === "series" ? `${t("Series")} · ${t("Consilium")}` : route.page === "decisions" ? `${t("Decisions")} · ${t("Consilium")}` : `${current ? chatTitle(current, 60) : t("Session")} · ${t("Consilium")}`;
  }, [route, sessions, lang]);

  // The dossier window (or tab) shows only the dossier: main.tsx renders it without the app around it.
  if (route.page === "dossier") return <DossierPage id={route.id} name={route.name} />;

  if (route.page === "settings")
    return (
      <div onClick={onLinkClick}>
        <SettingsPage
          section={route.section}
          onChanged={() => {
            refresh();
            void api.meta().then(setMeta, () => {});
          }}
        />
      </div>
    );

  if (route.page === "welcome")
    return (
      <div onClick={onLinkClick}>
        <Onboarding
          sessions={sessions}
          onDone={() => {
            refresh();
            void api.meta().then(setMeta, () => {});
          }}
        />
      </div>
    );

  const onSessionsChanged = (removed?: string) => {
    refresh();
    if (removed && route.page === "session" && route.id === removed) navigate("/", { replace: true });
  };
  const askAgain = (s: SessionSummary) => {
    setFollowUp(s);
    withTransition(() => {
      setSpaceId(s.space && spaces.some((x) => x.id === s.space) ? s.space : null);
      navigate("/");
    }, "page");
  };

  return (
    <div class="app" onClick={onLinkClick}>
      <Sidebar
        sessions={sessions}
        series={series}
        atHome={route.page === "new"}
        currentSeries={route.page === "series" ? route.id : null}
        decisions={{ due: decisions ? dueFirst(decisions).length : 0, open: route.page === "decisions" }}
        usage={usage}
        devTools={meta?.devTools}
        loading={{ sessions: !sessionsReady || !spacesReady, space: !!spaceId && !spacesReady, usage: !usageReady }}
        searching={route.page === "search"}
        currentId={route.page === "session" ? route.id : null}
        collapsed={collapsed}
        onCollapse={collapse}
        spaces={spaces}
        space={space}
        onSpace={(id) => {
          // Switching spaces on the home screen morphs the title, hint and starters in place.
          withTransition(() => {
            setSpaceId(id);
            navigate("/");
          }, route.page === "new" ? "space" : "page");
        }}
        onSettings={setSettings}
        onSessionsChanged={onSessionsChanged}
        onSessionAction={askAgain}
      />
      <main class="main">
        {route.page !== "session" && canGoBack() && (
          <div class="page-back">
            <Back sessions={sessions} named />
          </div>
        )}
        {route.page === "new" ? (
          <HomePage meta={meta} metaError={metaError} onStarted={refresh} onMetaChanged={() => api.meta().then(setMeta)} spaces={spaces} space={space} spacePending={!!spaceId && !spacesReady} onSettings={setSettings} followUp={followUp} onFollowUpTaken={() => setFollowUp(null)} draft={draft} ctx={context} usage={usage} />
        ) : route.page === "panels" ? (
          <PanelsPage meta={meta} metaError={metaError} sessions={sessions} space={space} onMetaChanged={() => api.meta().then(setMeta)} onUse={(id) => (startWithPanel(draft, id), navigate("/"))} />
        ) : route.page === "eval" ? (
          meta?.devTools && <EvalPage key={route.id ?? "setup"} id={route.id} meta={meta} />
        ) : route.page === "search" ? (
          <SearchPage route={route} />
        ) : route.page === "series" ? (
          <SeriesPage key={route.id} id={route.id} devTools={meta?.devTools} stamp={sessions.filter((s) => s.series?.id === route.id).map((s) => `${s.id}:${s.status}`).join()} onChanged={refresh} />
        ) : route.page === "decisions" ? (
          <DecisionsPage decisions={decisions} error={decisionsError} sessions={sessions} meta={meta} onChanged={loadDecisions} />
        ) : (
          <SessionPage key={route.id} id={route.id} tab={route.tab} find={route.find} meta={meta} spaces={spaces} sessions={sessions} decisions={decisions ?? []} onDecisionsChanged={loadDecisions} onChanged={refresh} onSessionsChanged={onSessionsChanged} onFollowUp={askAgain} />
        )}
      </main>
      {settings && (
        <SpaceSettings
          info={spacesInfo}
          space={settings === "new" ? null : settings}
          onClose={() => setSettings(null)}
          onSaved={(s) => {
            setSpacesInfo((info) => ({ ...info, spaces: info.spaces.some((x) => x.id === s.id) ? info.spaces.map((x) => (x.id === s.id ? s : x)) : [...info.spaces, s] }));
            if (settings === "new") setSpaceId(s.id);
          }}
          onRemoved={(id) => {
            setSpacesInfo((info) => ({ ...info, spaces: info.spaces.filter((x) => x.id !== id) }));
            if (spaceId === id) setSpaceId(null);
          }}
        />
      )}
    </div>
  );
}
