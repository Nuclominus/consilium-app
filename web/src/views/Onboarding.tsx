import { Skel } from "./Skeleton";
import { useKept } from "../kept";
import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../api";
import { host } from "../host";
import { withTransition } from "../motion";
import { goBack, href, navigate } from "../router";
import type { AgentStatus, ConnectionMode, ProviderId, SessionSummary, SetupStatus } from "../types";
import { Logo } from "./Logo";
import { forgetModels } from "./ModelSelect";
import { t } from "../i18n";
import { Back } from "./Back";
import { Seg } from "./Seg";
import { VoiceField } from "./Dictation";

const STEPS = ["Welcome", "Agent check", "Installation", "Connection", "Sessions folder", "Agent permissions", "Calls from other agents", "Trial consilium"];
const COLORS: Record<ProviderId, string> = { claude: "var(--blue)", gemini: "var(--orange)", gpt: "var(--purple)" };
const NAMES: Record<ProviderId, string> = { claude: "Claude", gemini: "Gemini", gpt: "ChatGPT" };
const DEMO_QUESTION = () => t("Should our team move from npm to pnpm?");

type Mark = "ok" | "warn" | "none" | "busy";

export function Onboarding({ sessions, onDone }: { sessions: SessionSummary[]; onDone: () => void }) {
  const [step, setStep] = useKept("step", 0);
  const [setup, setSetup] = useState<SetupStatus | null>(null);
  const [checking, setChecking] = useState<"install" | "login" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const checked = useRef(false);

  const agents = setup?.agents ?? [];
  const ready = agents.filter((a) => a.ready).length;

  const merge = (next: SetupStatus) =>
    setSetup((prev) => (prev ? { ...next, agents: prev.agents.map((a) => next.agents.find((n) => n.provider === a.provider) ?? a) } : next));

  /** Installed first (fast), then the sign-in check, which may start the agents. */
  const check = async (only?: ProviderId[]) => {
    setError(null);
    try {
      setChecking("install");
      merge(await api.setup({ only }));
      setChecking("login");
      merge(await api.setup({ login: true, only }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(null);
    }
  };

  useEffect(() => {
    void api.setup().then(setSetup, (e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    if (step === 1 && !checked.current) {
      checked.current = true;
      void check();
    }
  }, [step]);

  const go = (n: number) => withTransition(() => setStep(Math.max(0, Math.min(STEPS.length - 1, n))));
  /** Without an address: back to wherever the setup was opened from. */
  const finish = async (to?: string) => {
    await api.saveSetup({ onboarded: true }).catch(() => {});
    onDone();
    if (to) navigate(to, { replace: true });
    else goBack("/");
  };

  const skippable = step === 2 || step === 3;

  return (
    <div class="ob">
      <aside class="ob-steps" style="view-transition-name:ob-steps">
        <Back sessions={sessions} named />
        <div class="brand-row">
          <div class="brand">
            <Logo />
            <span>{t("Consilium")}</span>
          </div>
        </div>
        <ol>
          {STEPS.map((title, i) => (
            <li key={title} class={i === step ? "current" : i < step ? "done" : ""}>
              <button type="button" onClick={() => go(i)} aria-current={i === step ? "step" : undefined}>
                <span class="ob-num">{i < step ? "✓" : i + 1}</span>
                {t(title)}
              </button>
            </li>
          ))}
        </ol>
        <button type="button" class="ob-later" onClick={() => void finish()}>
          {t("Set up later")}
        </button>
      </aside>
      <div class="ob-body">
        <main class="ob-main" key={step} style="view-transition-name:ob-main">
          <div class="ob-count">
            {t("Step {n} of {total}", { n: step + 1, total: STEPS.length })}
          </div>
          {error && <div class="error enter">{error}</div>}
          {setup?.unreadableConnections && <UnreadableConnections file={setup.unreadableConnections} />}
          {step === 0 && <Welcome />}
          {step === 1 && <Check agents={agents} checking={checking} ready={ready} onRecheck={() => void check()} />}
          {step === 2 && <Install agents={agents} node={setup?.node ?? null} checking={checking} onRecheck={() => void check()} />}
          {step === 3 && <Login agents={agents} checking={checking !== null} onCheck={(p) => check([p])} onStatus={merge} onAgent={(a) => merge({ ...setup!, agents: [a], unreadableConnections: undefined })} />}
          {step === 4 && setup && <Folder setup={setup} onChange={merge} />}
          {step === 5 && <Permissions />}
          {step === 6 && setup && <AgentAccess setup={setup} onChange={merge} />}
          {step === 7 && <Trial agents={agents} onStarted={(id) => void finish(href({ page: "session", id, tab: "stream" }))} />}
        </main>
        <footer class="ob-foot" style="view-transition-name:ob-foot">
          {step > 0 && (
            <button type="button" class="btn ghost" onClick={() => go(step - 1)}>
              {t("Back")}
            </button>
          )}
          <span style="flex:1" />
          {skippable && (
            <button type="button" class="btn ghost" onClick={() => go(step + 1)}>
              {t("Skip step")}
            </button>
          )}
          {step === 0 && (
            <button type="button" class="btn" onClick={() => go(1)}>
              {t("Start setup")}
            </button>
          )}
          {step > 0 && step < STEPS.length - 1 && (
            <button type="button" class="btn" onClick={() => go(step + 1)}>
              {step === 5 ? t("Got it") : t("Next")}
            </button>
          )}
          {step === STEPS.length - 1 && (
            <button type="button" class="btn" onClick={() => void finish("/")}>
              {t("Open the composer")}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}

/** Saved connections (modes and keys) that could not be read; nothing is lost, but every agent works through its subscription. */
export function UnreadableConnections({ file, link = false }: { file: string; link?: boolean }) {
  return (
    <div class="error enter connections-note" role="alert">
      {t("The saved connections could not be read: {file}. Until you set them again, all agents work through their subscriptions. When you save a connection, a damaged file is kept next to it as a copy.", { file })}{" "}
      {link && <a href={href({ page: "welcome" })}>{t("Open agent settings")}</a>}
    </div>
  );
}

function Welcome() {
  return (
    <div class="ob-welcome">
      <div class="ob-logo">
        <Logo size={88} />
      </div>
      <h1>{t("Welcome to Consilium")}</h1>
      <p class="ob-lead">{t("You ask a question, several agents answer independently, critique each other's positions, and a moderator brings it all together in a report.")}</p>
      <ul class="ob-points">
        <li style="--c:var(--blue)">{t("Runs on your Claude, Gemini and ChatGPT subscriptions, or with API keys if you have no subscription.")}</li>
        <li style="--c:var(--orange)">{t("Everything runs on this computer, and sessions are saved in your folder.")}</li>
        <li style="--c:var(--purple)">{t("Setup takes a few minutes.")}</li>
      </ul>
    </div>
  );
}

function StatusMark({ mark, children }: { mark: Mark; children: string }) {
  return (
    <span class={`ob-mark ${mark}`}>
      {mark === "busy" ? (
        <span class="ob-spin" aria-hidden="true" />
      ) : (
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          {mark === "ok" && <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />}
          {mark === "warn" && (
            <>
              <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="2" />
              <path d="M8 5v3.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
            </>
          )}
          {mark === "none" && <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="3 3" />}
        </svg>
      )}
      {children}
    </span>
  );
}

function AgentName({ a }: { a: AgentStatus }) {
  return (
    <>
      <span class="ob-dot" style={`background:${COLORS[a.provider]}`} aria-hidden="true" />
      <div class="ob-agent">
        <b>{NAMES[a.provider]}</b>
        <span>
          {a.product} · {t(a.plan)}
        </span>
      </div>
    </>
  );
}

function Check({ agents, checking, ready, onRecheck }: { agents: AgentStatus[]; checking: "install" | "login" | null; ready: number; onRecheck: () => void }) {
  const missing = agents.filter((a) => !a.ready).map((a) => NAMES[a.provider]);
  return (
    <div class="ob-stack">
      <h1>{t("Checking agents")}</h1>
      <p class="ob-text">{t("Consilium looks for the CLIs on this computer and checks the subscription sign-in or API key. Two ready agents are enough to work.")}</p>
      {agents.length === 0 &&
        ["claude", "gemini", "gpt"].map((p) => (
          <div class="card ob-row" key={p} aria-busy="true">
            <span class="skel-stack" style="gap:6px;flex:1">
              <Skel w="60%" h={14} />
              <Skel w="40%" h={10} />
            </span>
            {[0, 1, 2].map((k) => (
              <div class="ob-cell" key={k}>
                <Skel w={64} h={10} />
                <Skel w={78} h={14} />
              </div>
            ))}
          </div>
        ))}
      {agents.map((a, i) => {
        const api = a.mode === "api";
        const install: [Mark, string] =
          checking === "install" && !a.version
            ? ["busy", t("checking")]
            : a.installed && a.outdated
              ? ["warn", t("{v}, update to {min}", { v: a.version ?? "", min: a.outdated.version })]
              : a.installed
                ? ["ok", a.version ?? t("yes")]
                : api
                  ? ["ok", t("not needed")]
                  : ["none", t("not found")];
        const login: [Mark, string] = api
          ? !a.keySource
            ? ["warn", t("no key")]
            : checking && a.signedIn === null
              ? ["busy", t("checking")]
              : a.signedIn === false
                ? ["warn", t("key rejected")]
                : ["ok", t("API key")]
          : !a.installed
          ? ["none", "—"]
          : checking && a.signedIn === null
            ? ["busy", t("checking")]
            : a.signedIn === true
              ? ["ok", t("done")]
              : a.signedIn === false
                ? ["warn", t("required")]
                : ["warn", t("unknown")];
        const state: [Mark, string] = a.ready ? ["ok", t("ready")] : !a.installed && !api ? ["none", t("can be skipped")] : checking ? ["busy", t("checking")] : ["warn", t("not ready")];
        return (
          <div class="card ob-row enter" key={a.provider} style={`--i:${i}`} title={a.outdated ? t(a.outdated.why) : a.detail && t(a.detail)}>
            <AgentName a={a} />
            <div class="ob-cell">
              <span>{t("Installed")}</span>
              <StatusMark mark={install[0]}>{install[1]}</StatusMark>
            </div>
            <div class="ob-cell">
              <span>{api ? t("Connection") : t("Sign-in")}</span>
              <StatusMark mark={login[0]}>{login[1]}</StatusMark>
            </div>
            <div class="ob-cell">
              <span>{t("State")}</span>
              <StatusMark mark={state[0]}>{state[1]}</StatusMark>
            </div>
          </div>
        );
      })}
      {agents.length > 0 && !checking && (
        <div class={`ob-banner enter ${ready >= 2 ? "good" : ""}`}>
          <b>
            {t("{ready} of {total} ready.", { ready, total: agents.length })}
          </b>
          {ready >= 2 ? t("That is enough for a consilium.") : t("Install and sign in to {names}, or connect them with an API key, to continue.", { names: missing.join(", ") })}
          <span style="flex:1" />
          <button type="button" class="btn ghost small" onClick={onRecheck}>
            {t("Check again")}
          </button>
        </div>
      )}
    </div>
  );
}

export function CommandBox({ command, terminal = true }: { command: string; terminal?: boolean }) {
  const [copied, setCopied] = useState(false);
  const [opened, setOpened] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(command).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  return (
    <div class="ob-cmd">
      <code>{command}</code>
      <button type="button" class="btn ghost small" onClick={() => void copy()}>
        {copied ? t("Copied") : t("Copy")}
      </button>
      {terminal && host.openTerminal && (
        <button type="button" class="btn small" onClick={() => void host.openTerminal!(command).then((ok) => setOpened(ok))}>
          {opened ? t("Opened") : t("Open in Terminal")}
        </button>
      )}
    </div>
  );
}

function Install({ agents, node, checking, onRecheck }: { agents: AgentStatus[]; node: string | null; checking: string | null; onRecheck: () => void }) {
  const missing = agents.filter((a) => !a.installed && a.mode !== "api");
  const nodeMajor = node ? Number(node.split(".")[0]) : 0;
  return (
    <div class="ob-stack">
      <h1>{missing.length ? t("Install the missing agents") : t("All agents are installed")}</h1>
      <p class="ob-text">
        {host.openTerminal
          ? t("Consilium installs nothing by itself. Copy the command or open it in Terminal, then press “Check again”. Without a subscription an agent can be connected with an API key on the next step, and then no CLI is needed.")
          : t("Consilium installs nothing by itself. Copy the command and run it in a terminal, then press “Check again”. Without a subscription an agent can be connected with an API key on the next step, and then no CLI is needed.")}
      </p>
      {missing.map((a, i) => (
        <div class="card ob-install enter" key={a.provider} style={`--i:${i}`}>
          <div class="ob-install-head">
            <AgentName a={a} />
            <StatusMark mark="none">{t("not found")}</StatusMark>
          </div>
          <CommandBox command={a.install} />
          <span class="ob-note">
            {t(a.installNote)}
            {a.provider === "gpt" && (node ? ` ${nodeMajor < 22 ? t("Found Node.js {v}: update it.", { v: node }) : t("Found Node.js {v}.", { v: node })}` : ` ${t("Node.js not found.")}`)}
          </span>
        </div>
      ))}
      {agents
        .filter((a) => a.installed || a.mode === "api")
        .map((a) => (
          <div class="card ob-row slim enter" key={a.provider}>
            <AgentName a={a} />
            {a.mode !== "api" && a.outdated ? (
              <span title={t(a.outdated.why)}>
                <StatusMark mark="warn">{t("{v}, update to {min}", { v: a.version ?? "", min: a.outdated.version })}</StatusMark>
              </span>
            ) : (
              <StatusMark mark="ok">{a.mode === "api" ? t("via API key, no CLI needed") : t("installed {v}", { v: a.version ?? "" }).trim()}</StatusMark>
            )}
          </div>
        ))}
      <div>
        <button type="button" class="btn ghost" onClick={onRecheck} disabled={checking !== null}>
          {checking ? t("Checking…") : t("Check again")}
        </button>
      </div>
    </div>
  );
}

interface ConnectionsProps {
  agents: AgentStatus[];
  /** The sign-in check is running. */
  checking: boolean;
  onCheck: (p: ProviderId) => Promise<void>;
  onStatus: (s: SetupStatus) => void;
  onAgent: (a: AgentStatus) => void;
}

function Login(props: ConnectionsProps) {
  return (
    <div class="ob-stack">
      <h1>{t("Connect the agents")}</h1>
      <p class="ob-text">
        {t("Subscription: you sign in inside the CLI itself, so Consilium never sees your passwords. API key: the agent works directly through the API without a CLI, paid per token in your provider account.")}
      </p>
      <Connections {...props} />
    </div>
  );
}

/** How each agent is connected: its subscription or an API key. */
export function Connections({ agents, checking, onCheck, onStatus, onAgent }: ConnectionsProps) {
  const [waiting, setWaiting] = useState<ProviderId | null>(null);
  const [limit, setLimit] = useState<number | null>(null);
  const [switching, setSwitching] = useState<ProviderId | null>(null);
  useEffect(() => {
    void api.usage().then((u) => setLimit(u.rateLimits.find((r) => r.provider === "claude")?.fiveHour?.percent ?? null), () => {});
  }, []);
  // While a sign-in runs in Terminal, look again every few seconds.
  useEffect(() => {
    if (!waiting) return;
    let stop = false;
    const started = Date.now();
    const tick = async () => {
      if (stop) return;
      const s = await api.setup({ login: true, only: [waiting] }).catch(() => null);
      if (stop) return;
      if (s) onStatus(s);
      if (s?.agents[0]?.signedIn === true || Date.now() - started > 5 * 60_000) setWaiting(null);
      else setTimeout(() => void tick(), 5000);
    };
    const t = setTimeout(() => void tick(), 4000);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [waiting]);

  const setMode = async (a: AgentStatus, mode: ConnectionMode) => {
    if (a.mode === mode) return;
    setSwitching(a.provider);
    try {
      onAgent(await api.connect(a.provider, { mode }));
      forgetModels(a.provider);
      if (mode === "subscription" && a.installed) void onCheck(a.provider);
    } finally {
      setSwitching(null);
    }
  };

  return (
    <>
      {agents.map((a, i) => (
        <div class="card ob-login enter" key={a.provider} style={`--i:${i}`}>
          <div class="ob-install-head">
            <AgentName a={a} />
            <Seg role="group" aria-label={t("How to connect {name}", { name: NAMES[a.provider] })} aria-busy={switching === a.provider}>
              <button type="button" aria-pressed={a.mode === "subscription"} onClick={() => void setMode(a, "subscription")}>
                {t("Subscription")}
              </button>
              <button type="button" aria-pressed={a.mode === "api"} onClick={() => void setMode(a, "api")}>
                {t("API key")}
              </button>
            </Seg>
          </div>
          {a.mode === "api" ? (
            <ApiKeyForm a={a} onAgent={onAgent} />
          ) : !a.installed ? (
            <span class="ob-note">{t("CLI is not installed. Install it on the previous step or connect the agent with an API key.")}</span>
          ) : (
            <>
              <div class="ob-login-status">
                <span class="ob-note">{SETUP_PLAN_NOTE(a)}</span>
                {a.provider === "claude" && limit !== null && a.signedIn && <span class="ob-note">{t("5-hour limit: {p}%", { p: limit })}</span>}
                {a.signedIn === true ? (
                  <StatusMark mark="ok">{t("done")}</StatusMark>
                ) : waiting === a.provider ? (
                  <StatusMark mark="busy">{t("waiting for sign-in…")}</StatusMark>
                ) : checking && a.signedIn !== false ? (
                  <StatusMark mark="busy">{t("Checking…")}</StatusMark>
                ) : (
                  <button
                    type="button"
                    class="btn small"
                    onClick={() => {
                      setWaiting(a.provider);
                      void host.openTerminal?.(a.login);
                    }}
                  >
                    {t("Sign in")}
                  </button>
                )}
              </div>
              {a.signedIn !== true && !(checking && a.signedIn !== false && !waiting) && (waiting === a.provider || !host.openTerminal) && (
                <div class="ob-login-help enter">
                  <span class="ob-note">
                    {host.openTerminal ? t("We opened Terminal with the sign-in.") + " " : t("Run in a terminal:") + " "}
                    {t(a.loginNote)}
                  </span>
                  <CommandBox command={a.login} />
                  {waiting === a.provider ? (
                    <button type="button" class="btn ghost small" onClick={() => setWaiting(null)}>
                      {t("Cancel")}
                    </button>
                  ) : (
                    <button type="button" class="btn ghost small" onClick={() => void onCheck(a.provider)}>
                      {t("Check sign-in")}
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      ))}
    </>
  );
}

const SETUP_PLAN_NOTE = (a: AgentStatus) => t("{product}, sign in to a {plan} subscription", { product: a.product, plan: t(a.plan) });

/** Paste, check and save a provider's API key. The saved key is never shown again, only its last 4 characters. */
function ApiKeyForm({ a, onAgent }: { a: AgentStatus; onAgent: (a: AgentStatus) => void }) {
  const [editing, setEditing] = useState(!a.keySource);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const placeholder = a.provider === "claude" ? "sk-ant-…" : a.provider === "gpt" ? "sk-…" : "AIza…";
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onAgent(await api.connect(a.provider, { key: key.trim() }));
      forgetModels(a.provider);
      setKey("");
      setEditing(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      onAgent(await api.connect(a.provider, { removeKey: true }));
      setEditing(true);
    } finally {
      setBusy(false);
    }
  };
  const where =
    a.keySource === "env"
      ? t("from the variable {names}", { names: a.keyEnv.join(t(" or ")) })
      : a.keySource === "keychain"
        ? t("from your Keychain item ({names})", { names: a.keyEnv.join(t(" or ")) })
        : a.keyEncrypted
          ? t("encrypted in Keychain")
          : t("in a private settings file");
  return (
    <div class="ob-key enter">
      {a.keySource && !editing ? (
        <div class="ob-key-saved">
          <StatusMark mark={a.signedIn === false ? "warn" : "ok"}>{a.signedIn === false ? t("key rejected") : t("key ••••{tail}", { tail: a.keyTail ?? "" })}</StatusMark>
          <span class="ob-note">{where}</span>
          <span style="flex:1" />
          <button type="button" class="btn ghost small" onClick={() => setEditing(true)} disabled={busy}>
            {t("Replace")}
          </button>
          {a.keySource === "saved" && (
            <button type="button" class="btn ghost small" onClick={() => void remove()} disabled={busy}>
              {t("Remove")}
            </button>
          )}
        </div>
      ) : (
        <form
          class="ob-key-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (key.trim()) void save();
          }}
        >
          <input
            type="password"
            autocomplete="off"
            spellcheck={false}
            aria-label={t("{name} API key", { name: NAMES[a.provider] })}
            placeholder={placeholder}
            value={key}
            onInput={(e) => setKey((e.target as HTMLInputElement).value)}
          />
          <button type="submit" class="btn small" disabled={busy || key.trim().length < 8}>
            {busy ? t("Checking…") : t("Check and save")}
          </button>
          {a.keySource && (
            <button type="button" class="btn ghost small" onClick={() => (setEditing(false), setKey(""), setError(null))}>
              {t("Cancel")}
            </button>
          )}
        </form>
      )}
      {error && <span class="ob-key-error">{error}</span>}
      <span class="ob-note">
        <a href={a.keyPage} target="_blank" rel="noreferrer">
          {t("Get a key")}
        </a>
        {" · "}
        {t("default model {model}; you can pick another in the participants panel.", { model: a.apiDefaultModel })}
        {a.keySource !== "env" && a.keySource !== "keychain" && ` ${t("Instead of saving, you can add a Keychain item or a variable named {name}; Consilium reads them itself.", { name: a.keyEnv[0] ?? "" })}`}
        {!a.canEncrypt && ` ${t("The key is stored as plain text in ~/.config/consilium/connections.json (readable only by you).")}`}
      </span>
    </div>
  );
}

/** The sessions folder and, in the desktop app, a way to choose another. */
export function useSessionsFolder(setup: SetupStatus, onChange: (s: SetupStatus) => void) {
  const [error, setError] = useState<string | null>(null);
  const change = async () => {
    const [dir] = (await host.pickPaths?.({ files: false, folders: true })) ?? [];
    if (!dir) return;
    try {
      const saved = await api.saveSetup({ sessionsDir: dir });
      onChange({ ...setup, sessionsDir: saved.sessionsDir });
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return { shown: setup.sessionsDir.replace(/^\/Users\/[^/]+/, "~"), error, change: setup.sessionsDirChangeable && host.pickPaths ? change : undefined };
}

function Folder({ setup, onChange }: { setup: SetupStatus; onChange: (s: SetupStatus) => void }) {
  const { shown, error, change } = useSessionsFolder(setup, onChange);
  return (
    <div class="ob-stack">
      <h1>{t("Where to keep sessions")}</h1>
      <p class="ob-text">{t("Each consilium is a separate folder with the transcript, the report and copies of the materials.")}</p>
      <div class="card ob-folder">
        <div class="ob-install-head">
          <div class="ob-agent">
            <b>{t("Sessions folder")}</b>
            <span>{shown}</span>
          </div>
          {change && (
            <button type="button" class="btn ghost small" onClick={() => void change()}>
              {t("Change…")}
            </button>
          )}
        </div>
        <pre class="ob-tree">{`${shown}/\n└ 2026-12-07-pnpm-migration/\n   ├ transcript.json\n   ├ report.md\n   └ materials/`}</pre>
        {!setup.sessionsDirChangeable && <span class="ob-note">{t("The folder was set when the server started (option -o).")}</span>}
        {error && <div class="error">{error}</div>}
      </div>
    </div>
  );
}

function Permissions() {
  return (
    <div class="ob-stack">
      <h1>{t("What agents can do")}</h1>
      <p class="ob-text">{t("Agents only think and search. Your own CLI settings, hooks and plugins are not loaded in a session.")}</p>
      <div class="ob-perms">
        <div class="card">
          <h2>{t("Allowed")}</h2>
          <ul class="ob-list ok">
            <li>{t("Read the files, folders and URLs you provide")}</li>
            <li>{t("Search and read web pages")}</li>
          </ul>
        </div>
        <div class="card">
          <h2>{t("Not allowed")}</h2>
          <ul class="ob-list no">
            <li>{t("Write or change files")}</li>
            <li>{t("Run commands")}</li>
            <li>{t("Read anything outside the session materials")}</li>
          </ul>
        </div>
      </div>
    </div>
  );
}

/** Lets Claude Code, Codex and other MCP clients start a consilium here and get the report back. */
export function AgentAccess({ setup, heading = true, onChange }: { setup: SetupStatus; heading?: boolean; onChange: (s: SetupStatus) => void }) {
  const [error, setError] = useState<string | null>(null);
  const toggle = async (allowAgents: boolean) => {
    try {
      const saved = await api.saveSetup({ allowAgents });
      onChange({ ...setup, allowAgents: saved.allowAgents });
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const bridge = setup.agentBridge?.command;
  const quoted = bridge && /\s/.test(bridge) ? `"${bridge}"` : bridge;
  const config = bridge ? JSON.stringify({ mcpServers: { consilium: { command: bridge } } }, null, 2) : "";
  return (
    <div class="ob-stack">
      {heading && <h1>{t("Calls from other agents")}</h1>}
      <p class="ob-text">
        {t("Claude Code, Codex, Antigravity CLI or another agent with MCP support can start a consilium here with a scenario, wait for it and get the report with a link that opens it in Consilium. Each such run shows in the sidebar with the agent's mark, and a space's context still waits for your approval.")}
      </p>
      <div class="card ob-folder">
        <label class="menu-row field-switch">
          <span>
            <b>{t("Allow agents to start a consilium")}</b>
            <br />
            <span class="hint muted">{t("Agents will spend your subscription limits, like a regular consilium.")}</span>
          </span>
          <input type="checkbox" role="switch" class="switch" checked={setup.allowAgents} disabled={!bridge} onChange={(e) => void toggle((e.target as HTMLInputElement).checked)} />
        </label>
        {!bridge && <span class="ob-note">{t("This server was started without agent access.")}</span>}
        {error && <div class="error">{error}</div>}
      </div>
      {bridge && setup.allowAgents && (
        <div class="card ob-folder enter">
          <b>Claude Code</b>
          <CommandBox command={`claude mcp add --scope user consilium -- ${quoted}`} terminal={false} />
          <b style="margin-top:8px">{t("Other agents (MCP config)")}</b>
          <pre class="ob-tree">{config}</pre>
          <span class="ob-note">{t("If Consilium is open, the new session shows up here right away. If it is closed, the consilium runs in the background without a window, and the report lands in this same sessions folder.")}</span>
        </div>
      )}
    </div>
  );
}

function Trial({ agents, onStarted }: { agents: AgentStatus[]; onStarted: (id: string) => void }) {
  const ready = new Set(agents.filter((a) => a.ready).map((a) => a.provider));
  const realPanel = ready.has("claude") && ready.has("gemini") ? "smoke" : null;
  const [mode, setMode] = useState<"demo" | "real">("demo");
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const { id } =
        mode === "demo"
          ? await api.start({ question: DEMO_QUESTION(), panel: "smoke", rounds: 1, demo: true })
          : await api.start({ question: question.trim(), panel: realPanel!, rounds: 1 });
      onStarted(id);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div class="ob-stack">
      <h1>{t("Try your first consilium")}</h1>
      <button type="button" class="scenario ob-choice" aria-pressed={mode === "demo"} onClick={() => setMode("demo")}>
        <b>{t("Demo")}</b>
        <span>{t("Demo agents discuss moving to pnpm. Shows the rounds, the critique and the report. No limits are spent.")}</span>
        <em>{t("0 calls · ~1 min")}</em>
      </button>
      <button
        type="button"
        class="scenario ob-choice"
        aria-pressed={mode === "real"}
        disabled={!realPanel}
        onClick={() => setMode("real")}
        title={realPanel ? undefined : t("Needs Claude and Gemini ready")}
      >
        <b>{t("A real short question")}</b>
        <span>{realPanel ? t("Claude and Gemini, one critique round.") : t("Needs Claude and Gemini ready.")}</span>
        <em>{t("~5 calls · ~3 min")}</em>
      </button>
      {mode === "real" && (
        <VoiceField>
          <textarea
            data-voice="text"
            aria-label={t("Your question")}
            class="ob-question enter"
            rows={2}
            value={question}
            placeholder={t("Your question")}
            onInput={(e) => setQuestion((e.target as HTMLTextAreaElement).value)}
          />
        </VoiceField>
      )}
      {error && <div class="error">{error}</div>}
      <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center">
        <button type="button" class="btn" disabled={busy || (mode === "real" && !question.trim())} onClick={() => void start()}>
          {busy ? t("Starting…") : mode === "demo" ? t("Start the demo") : t("Start the consilium")}
        </button>
        <span class="ob-note">{host.platform === "darwin" ? t("You can open the onboarding again: menu File › Agent settings.") : t("You can open the onboarding again from the sidebar.")}</span>
      </div>
    </div>
  );
}
