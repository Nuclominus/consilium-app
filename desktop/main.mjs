// Consilium for macOS: an Electron window around the same local server and web UI.
// The server runs inside this process on 127.0.0.1, a random port and a one-time token;
// the window is the only client. Agents still run as the user's own CLIs and subscriptions.
/* global process, Buffer, setTimeout */
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, safeStorage, shell } from "electron";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { loginShellEnv } from "./login-shell.mjs";
import { menuPoint, menuTemplate } from "./popup-menu.mjs";
import { createUpdater } from "./updater.mjs";
import { createViewSettings } from "./view-settings.mjs";
import { createDesktopVoice } from "./voice.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
/**
 * Build channel: `npm run desktop:dist:dev` stamps "consiliumChannel": "dev" into the bundled
 * package.json and names the app "Consilium Dev", so it installs next to the release build.
 * Both builds share ~/.config/consilium and the sessions folder; each has its own Electron data
 * folder and agent-api file, so both can run at once.
 */
const IS_DEV_BUILD = (() => {
  try {
    return JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).consiliumChannel === "dev";
  } catch {
    return false;
  }
})();
const APP_NAME = IS_DEV_BUILD ? "Consilium Dev" : "Consilium";
// The Keychain item is named after the app ("Consilium Dev Safe Storage"), so the dev build
// cannot open keys the release build sealed, and the release build could not open its keys.
// Its sealed keys go to a file of their own; everything else stays shared.
const CONFIG_DIR = process.env.CONSILIUM_CONFIG_DIR ?? path.join(os.homedir(), ".config", "consilium");
if (IS_DEV_BUILD && !process.env.CONSILIUM_CONNECTIONS) {
  process.env.CONSILIUM_CONNECTIONS = path.join(CONFIG_DIR, "connections-dev.json");
}
if (IS_DEV_BUILD) {
  // The single-instance lock lives in the data folder: a shared one made the dev build quit while the release build ran.
  app.setPath("userData", path.join(app.getPath("appData"), APP_NAME));
  // Agents reach the release build through agent-api.json; the dev build announces itself elsewhere.
  process.env.CONSILIUM_AGENT_API ??= path.join(CONFIG_DIR, "agent-api-dev.json");
}
// Window ground before the page paints: the chosen theme's, or the system's.
const BACKGROUND = { light: "#f3f6f9", dark: "#0b121c" };

/** @type {BrowserWindow | null} */
let win = null;

// The interface language: the page reports it (consilium:lang) and the menu, dialogs and notifications follow.
// English source strings; Ukrainian lines below. Kept in a file so a background start speaks it too.
const UK = {
  "Keychain is unavailable: the key could not be encrypted or read": "Keychain недоступний: ключ не вдалося зашифрувати чи прочитати",
  Quit: "Вийти",
  "Keep working in the background": "Працювати у фоні",
  Cancel: "Скасувати",
  "A consilium is still running": "Консиліум ще триває",
  "Consiliums running: {n}": "Тривають консиліуми: {n}",
  "Evaluation finished": "Оцінку завершено",
  "Evaluation paused": "Оцінку призупинено",
  "Click to open the results.": "Натисніть, щоб відкрити результати.",
  "If you quit, the agents stop and there will be no report. In the background the consilium finishes, and you get a notification with the report.":
    "Якщо вийти, агенти зупиняться і звіту не буде. У фоні консиліум завершиться, і ви отримаєте сповіщення зі звітом.",
  "If you quit now, the agents stop and there will be no report.": "Якщо вийти зараз, агенти зупиняться і звіту не буде.",
  "Consilium finished": "Консиліум завершено",
  "Consilium stopped without a summary": "Консиліум зупинився без підсумку",
  "Click to open the report.": "Натисніть, щоб відкрити звіт.",
  "{who} started a consilium": "{who} запустив консиліум",
  "Context of projects {names} is ready": "Контекст проєктів {names} готовий",
  "Context of project {names} is ready": "Контекст проєкту {names} готовий",
  "A model is unavailable": "Модель недоступна",
  "Choose another one, and the consilium will go on.": "Виберіть іншу, і консиліум продовжиться.",
  "Check the files, and the consilium will start.": "Перевірте файли, і консиліум почнеться.",
  "A new report in the series": "Новий звіт у серії",
  "Click to see what changed.": "Натисніть, щоб побачити, що змінилося.",
  "A recurring consilium could not start": "Консиліум за розкладом не запустився",
  "Time to check a decision": "Час перевірити рішення",
  "Decisions to check: {n}": "Рішень до перевірки: {n}",
  "Click to write down how it turned out.": "Натисніть, щоб записати, чим усе закінчилося.",
  "A planned consilium could not start": "Запланований консиліум не запустився",
  File: "Файл",
  "New question": "Нове питання",
  "Show the sessions folder in Finder": "Показати теку сесій у Finder",
  "Settings…": "Налаштування…",
  Settings: "Налаштування",
  "Agent settings…": "Налаштування агентів…",
  View: "Вигляд",
  "Consilium report": "Звіт консиліуму",
  "Done. Go back to Consilium and press “Check again”.": "Готово. Поверніться в Consilium і натисніть «Перевірити знову».",
  "Consilium did not start": "Consilium не запустився",
  agent: "агент",
  "Check for Updates…": "Перевірити оновлення…",
  "Restart to Update to {version}": "Перезапустити й оновити до {version}",
  "Update to {version}": "Оновити до {version}",
  Update: "Оновити",
  "Version {version} is available": "Доступна версія {version}",
  "Consilium downloads the update and restarts on the new version.": "Consilium завантажить оновлення й перезапуститься вже новим.",
  "Consilium is up to date": "У вас остання версія Consilium",
  "Version {version} is the latest.": "Версія {version} найновіша.",
  "Could not check for updates": "Не вдалося перевірити оновлення",
  "Consilium {version} is available": "Доступний Consilium {version}",
  "Open Consilium to update.": "Відкрийте Consilium, щоб оновитися.",
  "Version {version} is downloading": "Версія {version} завантажується",
  "Checking for updates…": "Перевіряю оновлення…",
  Later: "Пізніше",
  "Restart now": "Перезапустити зараз",
  "Restarting now stops the agents, and there will be no report. Later, the update installs when you quit Consilium.":
    "Якщо перезапустити зараз, агенти зупиняться і звіту не буде. Якщо пізніше, оновлення встановиться, коли ви вийдете з Consilium.",
};
const LANG_FILE = () => path.join(app.getPath("userData"), "ui-language");
let uiLang = "uk";
try {
  uiLang = readFileSync(LANG_FILE(), "utf8").trim() === "en" ? "en" : "uk";
} catch {
  // First start: Ukrainian, as the page.
}
/** Translate an English source string; `{name}` placeholders are filled from vars. */
function tr(en, vars = {}) {
  const s = uiLang === "uk" ? (UK[en] ?? en) : en;
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}
/** @type {{ url: string, origin: string, close: () => void, running: () => Promise<number>, scheduled: () => Promise<boolean>, sessionsDir: () => string } | null} */
let server = null;

if (!app.requestSingleInstanceLock()) app.quit();
app.setName(APP_NAME);

// consilium://session/<id>[/report|/map] links (from the MCP bridge's answers) open that chat.
// macOS delivers them by "open-url", possibly before the window exists.
// The release build owns the scheme; the dev build never claims it.
if (!IS_DEV_BUILD) {
  if (process.defaultApp) app.setAsDefaultProtocolClient("consilium", process.execPath, [path.resolve(process.argv[1] ?? ".")]);
  else app.setAsDefaultProtocolClient("consilium");
}
/** @type {string | null} */
let pendingLink = null;
app.on("open-url", (e, url) => {
  e.preventDefault();
  openLink(url);
});

/** consilium://session/<id>/report -> /s/<id>/report; anything else opens the home screen. */
function linkPath(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "consilium:") return null;
    const parts = [u.hostname, ...u.pathname.split("/")].filter(Boolean).map(decodeURIComponent);
    if (parts[0] === "session" && parts[1] && /^[\p{L}\p{N}_.-]+$/u.test(parts[1]) && !parts[1].startsWith(".")) {
      const tail = parts[2] === "report" || parts[2] === "map" ? `/${parts[2]}` : "";
      return `/s/${encodeURIComponent(parts[1])}${tail}`;
    }
    return "/";
  } catch {
    return null;
  }
}

function openLink(url) {
  const to = linkPath(url);
  if (!to) return;
  if (!server) pendingLink = to;
  else goTo(to);
}

const load = (rel) => import(pathToFileURL(path.join(root, rel)).href);

// Started now, so the login shell, the server's modules and Electron's own start-up run side by
// side. The window does not wait for the shell: what starts a CLI does (src/process/environment.ts).
const connectionsModule = load("dist/agents/connections.js");
const shellEnv = connectionsModule.then(({ KEY_ENV }) => loginShellEnv(Object.values(KEY_ENV).flat()));
const serverModules = Promise.all([load("dist/server/server.js"), load("dist/agents/factory.js"), load("dist/setup/setup.js")]);
// Errors surface where they are awaited; this only keeps Node from reporting them early.
shellEnv.catch(() => {});
serverModules.catch(() => {});

/** Env first, then the folder chosen in onboarding, then ~/Documents/Consilium. */
async function initialSessionsDir() {
  const [, , { readSettings }] = await serverModules;
  const dir = process.env.CONSILIUM_SESSIONS || (await readSettings()).sessionsDir || path.join(app.getPath("documents"), "Consilium");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * API keys are sealed with Electron safeStorage: on macOS the encryption key lives in the
 * Keychain, so connections.json holds only ciphertext that no other app or user can open.
 *
 * The Keychain is touched only when a key is saved or a saved key is used, never at start:
 * any safeStorage call, isEncryptionAvailable() included, reads the "Consilium Safe Storage"
 * item, and macOS asks for the login password again after every ad-hoc-signed rebuild. People
 * on subscriptions alone should never see that prompt.
 */
async function useKeychainForApiKeys() {
  const { connections } = await connectionsModule;
  if (process.platform !== "darwin" && !safeStorage.isEncryptionAvailable()) return;
  const ready = () => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error(tr("Keychain is unavailable: the key could not be encrypted or read"));
  };
  connections.setCodec({
    name: "keychain",
    encrypt: (plain) => {
      ready();
      return safeStorage.encryptString(plain).toString("base64");
    },
    decrypt: (sealed) => {
      ready();
      return safeStorage.decryptString(Buffer.from(sealed, "base64"));
    },
  });
}

async function startServer() {
  const [{ connections }, { holdUntilLoaded }] = await Promise.all([connectionsModule, load("dist/process/environment.js")]);
  holdUntilLoaded(
    shellEnv.then(({ PATH, keys }) => {
      process.env.PATH = PATH;
      connections.setEnv(keys);
    }),
  );
  await useKeychainForApiKeys();
  const [{ createConsiliumServer, defaultWebDir }, { createAgent }] = await serverModules;
  const token = randomBytes(24).toString("base64url");
  // Outside agents (`consilium mcp`) get their own token: it opens only /api/agent/*.
  const agentToken = randomBytes(24).toString("base64url");
  const { server: http, sessions, evals, series, decisions, planned } = createConsiliumServer({
    agentToken,
    onAgentStart: notifyAgentStart,
    onAgentChange: () => win?.webContents.send("consilium:sessions-changed"),
    sessionsDir: await initialSessionsDir(),
    seriesFile: path.join(CONFIG_DIR, "schedules.json"),
    decisionsFile: path.join(CONFIG_DIR, "decisions.json"),
    plannedDir: path.join(CONFIG_DIR, "planned"),
    createAgent,
    webDir: defaultWebDir(),
    token,
    sessionsDirChangeable: !process.env.CONSILIUM_SESSIONS,
    liveLimits: true,
    // A session deleted from the sidebar goes to the Trash, so it can be put back from Finder.
    trash: (dir) => shell.trashItem(dir),
    devTools: IS_DEV_BUILD,
  });
  await new Promise((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, "127.0.0.1", resolve);
  });
  const origin = `http://127.0.0.1:${http.address().port}`;
  writeAgentApi({ origin, token: agentToken, pid: process.pid, kind: "app" });
  // An evaluation counts as one, whichever of its answers is in progress.
  const running = async () => (await sessions.list()).filter((x) => !x.evalRun && !x.elsewhere && ["preparing", "review", "running"].includes(x.status)).length + (evals.activeId ? 1 : 0) + sessions.asking();
  sessions.onFinished(notifyFinished);
  evals.onStopped(notifyEvalStopped);
  sessions.onContextReady(notifyContextReady);
  sessions.onModelNeeded(notifyModelNeeded);
  series.onStarted(() => win?.webContents.send("consilium:sessions-changed"));
  series.onRetry(() => win?.webContents.send("consilium:sessions-changed"));
  series.onFailed(notifySeriesFailed);
  series.start();
  decisions.onDue(notifyDecisionsDue);
  decisions.start();
  planned?.onStarted(() => win?.webContents.send("consilium:sessions-changed"));
  planned?.onFailed((p) => notify({ title: tr("A planned consilium could not start"), subtitle: clip(p.question), body: p.error.slice(0, 200) }, "/"));
  planned?.start();
  const close = () => {
    http.close();
    void series.stop();
    void decisions.stop();
    planned?.stop();
  };
  return { url: `${origin}/?token=${token}`, origin, close, running, scheduled: async () => (await series.hasActive()) || ((await planned?.hasActive()) ?? false), sessionsDir: () => sessions.sessionsDir };
}

function windowGround() {
  const theme = viewSettingsStore().all()["consilium-theme"] ?? (nativeTheme.shouldUseDarkColors ? "dark" : "light");
  return theme === "dark" ? BACKGROUND.dark : BACKGROUND.light;
}

function createWindow(pathname = "/") {
  win = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: APP_NAME,
    backgroundColor: windowGround(),
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 14, y: 13 },
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  win.once("ready-to-show", () => win?.show());
  win.on("closed", () => {
    win = null;
    settingsWindow?.close();
  });
  // Closing the window quits the app (no lingering Dock icon). While a consilium runs, ask:
  // quit (agents stop), keep working in the background (a notification brings the report), or stay.
  // With "Open at login" on and a consilium on a schedule, the app stays for the next run without asking.
  win.on("close", (e) => {
    if (quitting || keepInBackground || !server) return;
    e.preventDefault();
    const w = win;
    void Promise.all([server.running(), openAtLogin() === true && server.scheduled()]).then(([n, stay]) => {
      if (stay) {
        keepInBackground = true;
        w?.close();
        keepInBackground = false;
        return;
      }
      if (n === 0) {
        quitting = true;
        server?.close();
        app.quit();
        return;
      }
      const answer = dialog.showMessageBoxSync(w ?? undefined, {
        type: "warning",
        buttons: [tr("Quit"), tr("Keep working in the background"), tr("Cancel")],
        defaultId: 1,
        cancelId: 2,
        message: n === 1 ? tr("A consilium is still running") : tr("Consiliums running: {n}", { n }),
        detail: tr("If you quit, the agents stop and there will be no report. In the background the consilium finishes, and you get a notification with the report."),
      });
      if (answer === 0) {
        quitting = true;
        server?.close();
        app.quit();
      } else if (answer === 1) {
        keepInBackground = true;
        w?.close();
        keepInBackground = false;
      }
    });
  });

  keepInApp(win.webContents);
  void win.loadURL(server.url);
  // The token address always lands on "/"; then the page moves itself to the asked one.
  if (pathname !== "/") win.webContents.once("did-finish-load", () => win?.webContents.send("consilium:navigate", pathname));
}

/** A window only ever shows our own server; any other link opens in the default browser. */
function keepInApp(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(server.origin)) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (e, url) => {
    if (!url.startsWith(server.origin)) {
      e.preventDefault();
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    }
  });
}

/** Open dossier windows by "<session>/<file>", so a second click brings the window forward. */
const dossierWindows = new Map();

/**
 * A Deep Research dossier in its own window. It loads the dossier's address directly: the token
 * cookie the main window got is shared, and the page renders only the dossier there.
 */
function openDossierWindow(id, name) {
  const key = `${id}/${name}`;
  const open = dossierWindows.get(key);
  if (open && !open.isDestroyed()) {
    if (open.isMinimized()) open.restore();
    open.focus();
    return;
  }
  const w = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 640,
    minHeight: 480,
    show: false,
    title: APP_NAME,
    backgroundColor: windowGround(),
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 14, y: 13 },
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  dossierWindows.set(key, w);
  w.once("ready-to-show", () => w.show());
  w.on("closed", () => dossierWindows.get(key) === w && dossierWindows.delete(key));
  keepInApp(w.webContents);
  void w.loadURL(`${server.origin}/s/${encodeURIComponent(id)}/research/${encodeURIComponent(name)}`);
}

/** @type {BrowserWindow | null} */
let settingsWindow = null;
const SETTINGS_SECTIONS = new Set(["general", "agents", "voice", "sessions", "limits", "access"]);

/** The settings in a window of their own: one for the whole app. */
function openSettingsWindow(section) {
  if (!server) return;
  const pathname = SETTINGS_SECTIONS.has(section) ? `/settings/${section}` : "/settings";
  if (settingsWindow) {
    if (pathname !== "/settings") settingsWindow.webContents.send("consilium:navigate", pathname);
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  const w = new BrowserWindow({
    width: 860,
    height: 560,
    minWidth: 700,
    minHeight: 420,
    show: false,
    maximizable: false,
    fullscreenable: false,
    title: tr("Settings"),
    backgroundColor: windowGround(),
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: 18 },
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  settingsWindow = w;
  w.once("ready-to-show", () => w.show());
  w.on("closed", () => (settingsWindow = null));
  keepInApp(w.webContents);
  // Without a main window there is no session cookie yet: the token address sets it.
  if (win) void w.loadURL(`${server.origin}${pathname}`);
  else void w.loadURL(server.url).then(() => w.loadURL(`${server.origin}${pathname}`), () => {});
}

/** Shows the window on `pathname`, moving inside the page (no reload) when it is already open. */
function goTo(pathname) {
  if (!win) createWindow(pathname);
  else {
    win.webContents.send("consilium:navigate", pathname);
    if (win.isMinimized()) win.restore();
    win.show();
  }
  win?.focus();
  app.focus({ steal: true });
}

/** Where `consilium mcp` finds this app: ~/.config/consilium/agent-api.json (agent-api-dev.json for the dev build), this user only. */
const AGENT_API_FILE = process.env.CONSILIUM_AGENT_API ?? path.join(CONFIG_DIR, "agent-api.json");

function writeAgentApi(info) {
  mkdirSync(path.dirname(AGENT_API_FILE), { recursive: true });
  const tmp = `${AGENT_API_FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(info) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, AGENT_API_FILE);
}

function removeAgentApi() {
  try {
    if (JSON.parse(readFileSync(AGENT_API_FILE, "utf8")).pid === process.pid) rmSync(AGENT_API_FILE, { force: true });
  } catch {
    // Already gone, or another Consilium's.
  }
}

// Keep a reference: a garbage-collected Notification loses its click handler.
const shownNotifications = new Set();

/** Shows a system notification; clicking it opens `to` in the app. */
function notify(options, to) {
  if (!Notification.isSupported()) return;
  const n = new Notification(options);
  shownNotifications.add(n);
  const forget = () => shownNotifications.delete(n);
  n.on("click", () => {
    forget();
    goTo(to);
  });
  n.on("close", forget);
  n.show();
}

const clip = (text) => (text.length > 140 ? `${text.slice(0, 139)}…` : text);

/** A system notification when a consilium ends; clicking it opens that session's report. */
function notifyFinished(summary) {
  // Nobody answered in a planned run: it is tried again, and notifySeriesFailed reports the last try.
  if (summary.unanswered && summary.series?.due) return;
  const ok = summary.status === "done";
  const series = summary.series && ok;
  const question = clip(summary.question);
  const options = {
    title: series ? tr("A new report in the series") : ok ? tr("Consilium finished") : tr("Consilium stopped without a summary"),
    subtitle: summary.panelName,
    body: ok ? `${question}\n${series ? tr("Click to see what changed.") : tr("Click to open the report.")}` : question,
  };
  notify(options, series ? `/series/${encodeURIComponent(summary.series.id)}` : `/s/${encodeURIComponent(summary.id)}/report`);
}

/** A planned run was given up after several tries. */
function notifySeriesFailed(series, error) {
  win?.webContents.send("consilium:sessions-changed");
  notify({ title: tr("A recurring consilium could not start"), subtitle: clip(series.question), body: error.slice(0, 200) }, `/series/${encodeURIComponent(series.id)}`);
}

/** Review days that came, or passed while the app was closed: one notification for all of them. */
function notifyDecisionsDue(due) {
  win?.webContents.send("consilium:sessions-changed");
  const one = due.length === 1;
  notify(
    {
      title: one ? tr("Time to check a decision") : tr("Decisions to check: {n}", { n: due.length }),
      body: `${clip(due.map((d) => d.title).join(" · "))}\n${tr("Click to write down how it turned out.")}`,
    },
    "/decisions",
  );
}

/** An evaluation ended, or paused by itself (a limit ran out, several answers in a row failed). */
function notifyEvalStopped(run) {
  notify({ title: run.status === "done" ? tr("Evaluation finished") : tr("Evaluation paused"), body: `${run.set.name}\n${tr("Click to open the results.")}` }, `/eval/${encodeURIComponent(run.id)}`);
}

/** An outside agent started a consilium: say so, and let a click open the chat. */
function notifyAgentStart({ id, question, requestedBy }) {
  win?.webContents.send("consilium:sessions-changed");
  notify({ title: tr("{who} started a consilium", { who: requestedBy === "agent" ? tr("agent") : requestedBy }), body: clip(question) }, `/s/${encodeURIComponent(id)}`);
}

/** The person is looking at this chat, so what it asks is already in front of them. */
function watching(chat) {
  if (!win || !win.isFocused() || win.isMinimized()) return false;
  try {
    return new URL(win.webContents.getURL()).pathname.replace(/\/(report|map)$/, "") === chat;
  } catch {
    return false;
  }
}

function notifyModelNeeded(summary) {
  const chat = `/s/${encodeURIComponent(summary.id)}`;
  if (watching(chat)) return;
  notify({ title: tr("A model is unavailable"), body: `${clip(summary.question)}\n${tr("Choose another one, and the consilium will go on.")}` }, chat);
}

/** The librarians are done and the context waits for approval. */
function notifyContextReady(summary, spaceNames) {
  const chat = `/s/${encodeURIComponent(summary.id)}`;
  if (watching(chat)) return;
  const question = clip(summary.question);
  const names = spaceNames.join(", ");
  const options = {
    title: spaceNames.length > 1 ? tr("Context of projects {names} is ready", { names }) : tr("Context of project {names} is ready", { names }),
    body: `${question}\n${tr("Check the files, and the consilium will start.")}`,
  };
  notify(options, chat);
}

/**
 * Updates come only to the packaged release build: the dev build would be replaced by a release,
 * and an unpacked `electron .` has nothing to replace.
 */
let menuUpdate = "";
const updates = createUpdater({
  enabled: app.isPackaged && !IS_DEV_BUILD && process.platform === "darwin",
  tr,
  window: () => win,
  parent: () => BrowserWindow.getFocusedWindow(),
  show: () => {
    if (!win) return goTo("/");
    if (win.isMinimized()) win.restore();
    win.show();
    app.focus({ steal: true });
  },
  running: () => server?.running() ?? Promise.resolve(0),
  beforeInstall: () => {
    quitting = true;
    server?.close();
  },
  onChange: (state) => {
    win?.webContents.send("consilium:update", state);
    // The menu names the version on offer; download progress does not rebuild it.
    const key = `${state.state} ${state.version ?? ""}`;
    if (key !== menuUpdate) buildMenu();
    menuUpdate = key;
  },
});

function buildMenu() {
  const isMac = process.platform === "darwin";
  const update = updates.state();
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const updateItems = updates.enabled
    ? [
        update.state === "ready" && update.version
          ? { label: tr("Restart to Update to {version}", { version: update.version }), click: () => void updates.install() }
          : update.state === "available" && update.version
            ? { label: tr("Update to {version}", { version: update.version }), click: () => void updates.install() }
            : { label: tr("Check for Updates…"), click: () => void updates.check(true) },
        { type: "separator" },
      ]
    : [];
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [
    ...(isMac
      ? [
          {
            label: APP_NAME,
            submenu: [
              { role: "about" },
              { type: "separator" },
              { label: tr("Settings…"), accelerator: "CmdOrCtrl+,", click: () => openSettingsWindow() },
              ...updateItems,
              ...(updateItems.length ? [] : [{ type: "separator" }]),
              { role: "services" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          },
        ]
      : []),
    {
      label: tr("File"),
      submenu: [
        { label: tr("New question"), accelerator: "CmdOrCtrl+N", click: () => goTo("/") },
        { type: "separator" },
        { label: tr("Show the sessions folder in Finder"), click: () => server && void shell.openPath(server.sessionsDir()) },
        ...(isMac ? [] : [{ label: tr("Settings…"), accelerator: "CmdOrCtrl+,", click: () => openSettingsWindow() }]),
        { label: tr("Agent settings…"), click: () => goTo("/welcome") },
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: tr("View"),
      submenu: [{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }],
    },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

ipcMain.on("consilium:lang", (event, lang) => {
  if (!server || !event.senderFrame?.url.startsWith(server.origin) || (lang !== "uk" && lang !== "en") || lang === uiLang) return;
  uiLang = lang;
  try {
    writeFileSync(LANG_FILE(), lang);
  } catch {
    // Not saved: the page reports it again on the next start.
  }
  buildMenu();
});

/** @type {ReturnType<typeof createViewSettings> | null} */
let viewSettings = null;
// Versions without this file left the last language only in ui-language.
const viewSettingsStore = () => (viewSettings ??= createViewSettings(path.join(app.getPath("userData"), "view-settings.json"), { "consilium-lang": uiLang }));
// Synchronous: the page needs its theme and language before the first paint.
ipcMain.on("consilium:view-settings", (event) => {
  event.returnValue = server && event.senderFrame?.url.startsWith(server.origin) ? viewSettingsStore().all() : {};
});
ipcMain.on("consilium:save-view-setting", (event, key, value) => {
  if (!server || !event.senderFrame?.url.startsWith(server.origin)) return;
  viewSettingsStore().set(key, value);
  const now = viewSettingsStore().all()[key] ?? null;
  for (const w of BrowserWindow.getAllWindows()) if (w.webContents !== event.sender) w.webContents.send("consilium:view-setting", key, now);
});

const fromPage = (event) => !!server && !!event.senderFrame?.url.startsWith(server.origin);

ipcMain.handle("consilium:popup-menu", (event, items, at) => {
  const w = BrowserWindow.fromWebContents(event.sender);
  const point = menuPoint(at, event.sender.getZoomFactor());
  if (!fromPage(event) || !w || !point) return null;
  return new Promise((resolve) => {
    const menu = Menu.buildFromTemplate(menuTemplate(items, resolve));
    // The menu may report that it closed just before the click that closed it.
    menu.popup({ window: w, ...point, callback: () => setTimeout(() => resolve(null), 150) });
  });
});

ipcMain.handle("consilium:settings", (event, section) => {
  if (fromPage(event)) openSettingsWindow(section);
});
/** Pages the settings window leads to in the main one. */
const SETTINGS_LINKS = new Set(["/welcome", "/panels", "/eval"]);
ipcMain.handle("consilium:open-page", (event, pathname) => {
  if (fromPage(event) && SETTINGS_LINKS.has(pathname)) goTo(pathname);
});
ipcMain.on("consilium:settings-changed", (event) => {
  if (fromPage(event) && win && win.webContents !== event.sender) win.webContents.send("consilium:settings-changed");
});
// Shown, never opened: the page can choose this folder, and opening an app bundle would run it.
ipcMain.handle("consilium:reveal-sessions-dir", (event) => {
  if (!fromPage(event) || !existsSync(server.sessionsDir())) return false;
  shell.showItemInFolder(server.sessionsDir());
  return true;
});
ipcMain.handle("consilium:update-check", (event) => {
  if (!fromPage(event) || !updates.enabled) return false;
  void updates.check(true);
  return true;
});

/** true, false, "blocked" when System Settings does not allow it, or null: an unpacked `electron .` would register Electron itself. */
function openAtLogin() {
  if (process.platform !== "darwin" || !app.isPackaged) return null;
  const s = app.getLoginItemSettings();
  return s.status === "requires-approval" ? "blocked" : s.openAtLogin;
}
ipcMain.handle("consilium:open-at-login", (event) => (server && event.senderFrame?.url.startsWith(server.origin) ? openAtLogin() : null));
ipcMain.handle("consilium:set-open-at-login", (event, on) => {
  if (!server || !event.senderFrame?.url.startsWith(server.origin) || openAtLogin() === null) return null;
  app.setLoginItemSettings({ openAtLogin: on === true });
  return openAtLogin();
});

// The sidebar's update card: the current state when the page loads, and its "Update" button.
ipcMain.handle("consilium:update-state", (event) => (fromPage(event) && updates.enabled ? updates.state() : null));
ipcMain.handle("consilium:update-install", async (event) => {
  if (!server || !event.senderFrame?.url.startsWith(server.origin)) return;
  await updates.install();
});

ipcMain.handle("consilium:pick", async (event, opts) => {
  if (!server || !event.senderFrame?.url.startsWith(server.origin)) return [];
  const properties = ["multiSelections"];
  if (opts?.files !== false) properties.push("openFile");
  if (opts?.folders) properties.push("openDirectory");
  const parent = BrowserWindow.fromWebContents(event.sender);
  const result = parent ? await dialog.showOpenDialog(parent, { properties }) : await dialog.showOpenDialog({ properties });
  return result.canceled ? [] : result.filePaths;
});

// "Export PDF" in the report pane: ask where to save, then print the page with its print stylesheet,
// which leaves only the report, on light A4 pages, with the title and page numbers in the footer.
const PDF_FOOTER = `<div style="width:100%;margin:0 0.6in;display:flex;justify-content:space-between;gap:16px;font-family:-apple-system,system-ui,sans-serif;font-size:8px;color:#55677d"><span class="title" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span><span style="white-space:nowrap"><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`;

ipcMain.handle("consilium:pdf", async (event, name) => {
  if (!server || !event.senderFrame?.url.startsWith(server.origin)) return null;
  const base =
    String(typeof name === "string" ? name : "")
      // eslint-disable-next-line no-control-regex -- control characters are not allowed in file names
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80)
      .trim() || tr("Consilium report");
  const parent = BrowserWindow.fromWebContents(event.sender);
  const options = { defaultPath: path.join(app.getPath("downloads"), `${base}.pdf`), filters: [{ name: "PDF", extensions: ["pdf"] }] };
  const { canceled, filePath } = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
  if (canceled || !filePath) return null;
  // The page margins are painted with the window's own background, which is dark in the dark theme.
  const ground = parent?.getBackgroundColor();
  parent?.setBackgroundColor("#ffffff");
  const data = await event.sender
    .printToPDF({
      pageSize: "A4",
      printBackground: true,
      margins: { top: 0.6, bottom: 0.75, left: 0.6, right: 0.6 },
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: PDF_FOOTER,
      generateTaggedPDF: true,
      generateDocumentOutline: true,
    })
    .finally(() => ground && parent?.setBackgroundColor(ground));
  await writeFile(filePath, data);
  shell.showItemInFolder(filePath);
  return filePath;
});

const SESSION_ID = /^[\p{L}\p{N}_.-]+$/u;
const validSessionId = (id) => typeof id === "string" && SESSION_ID.test(id) && !id.startsWith(".");
/** A dossier file as the session store names it: research/<seat>.md, nothing else. */
const DOSSIER_NAME = /^[\p{L}\p{N}_-]+\.md$/u;

// The sidebar's session menu: show the session's folder (transcript, report, materials) in Finder.
// The dossier window passes its own file, research/<name>.md, to show that file instead.
ipcMain.handle("consilium:reveal", async (event, id, file) => {
  if (!server || !event.senderFrame?.url.startsWith(server.origin) || !validSessionId(id)) return false;
  let target = path.join(server.sessionsDir(), id);
  if (file !== undefined) {
    const name = typeof file === "string" && file.startsWith("research/") ? file.slice("research/".length) : "";
    if (!DOSSIER_NAME.test(name)) return false;
    target = path.join(target, "research", name);
  }
  if (!existsSync(target)) return false;
  shell.showItemInFolder(target);
  return true;
});

// The report's Deep Research card: open one dossier in its own window.
ipcMain.handle("consilium:dossier", async (event, id, name) => {
  if (!server || !event.senderFrame?.url.startsWith(server.origin) || !validSessionId(id)) return false;
  if (typeof name !== "string" || !DOSSIER_NAME.test(name)) return false;
  if (!existsSync(path.join(server.sessionsDir(), id, "research", name))) return false;
  openDossierWindow(id, name);
  return true;
});

// The sidebar's space menu: show a space's project folder in Finder. Only folders of known spaces,
// looked up by id, so the page cannot reveal an arbitrary path.
ipcMain.handle("consilium:reveal-space", async (event, id) => {
  if (!server || !event.senderFrame?.url.startsWith(server.origin) || typeof id !== "string") return false;
  const { SpaceStore } = await load("dist/project/spaces.js");
  const space = await new SpaceStore().get(id);
  if (!space || !existsSync(space.path)) return false;
  shell.showItemInFolder(space.path);
  return true;
});

// Onboarding: open one of its install or sign-in commands in Terminal. Only those exact commands:
// the page cannot make the app run anything else. A .command file needs no Automation permission.
ipcMain.handle("consilium:terminal", async (event, command) => {
  if (!server || !event.senderFrame?.url.startsWith(server.origin) || typeof command !== "string") return false;
  const { SETUP_COMMANDS } = await load("dist/setup/setup.js");
  const allowed = Object.values(SETUP_COMMANDS).flatMap((c) => [c.install, c.login]);
  if (!allowed.includes(command)) return false;
  const file = path.join(app.getPath("temp"), `consilium-${randomBytes(4).toString("hex")}.command`);
  writeFileSync(file, `#!/bin/zsh -l\nclear\necho "Consilium: ${command.replace(/"/g, "")}"\n${command}\necho\necho "${tr("Done. Go back to Consilium and press “Check again”.")}"\n`);
  chmodSync(file, 0o700);
  return (await shell.openPath(file)) === "";
});

app.on("second-instance", (_e, argv) => {
  // Windows and Linux pass a consilium:// link as an argument of the second launch.
  const link = argv.find((a) => a.startsWith("consilium://"));
  if (link) return openLink(link);
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  } else if (server) goTo("/");
});

/** @type {ReturnType<typeof createDesktopVoice> | null} */
let voice = null;
app.on("will-quit", () => voice?.close());

app.whenReady().then(async () => {
  voice = createDesktopVoice({
    load,
    dir: path.join(app.getPath("userData"), "voice"),
    helpersDir: app.isPackaged ? path.join(process.resourcesPath, "voice") : path.join(root, "native", "bin"),
    origin: () => server?.origin,
    fromPage,
    broadcast: (channel, ...args) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, ...args);
    },
  });
  try {
    server = await startServer();
  } catch (err) {
    dialog.showErrorBox(tr("Consilium did not start"), err instanceof Error ? err.message : String(err));
    app.quit();
    return;
  }
  buildMenu();
  const firstLink = pendingLink ?? linkPath(process.argv.find((a) => a.startsWith("consilium://")) ?? "");
  pendingLink = null;
  // Opened by macOS at login for the schedules: no window until the person asks for one.
  const quiet = !firstLink && openAtLogin() === true && app.getLoginItemSettings().wasOpenedAtLogin && (await server.scheduled());
  if (!quiet) createWindow(firstLink ?? "/");
  updates.start();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().every((w) => w === settingsWindow)) createWindow();
  });
});

// Closing the last window quits, on macOS too, unless the person chose to keep a running consilium in the background.
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
// Quitting stops the agents of a running consilium: ask first.
let quitting = false;
let keepInBackground = false;
app.on("will-quit", removeAgentApi);
app.on("before-quit", (e) => {
  if (quitting || !server) return;
  e.preventDefault();
  void server.running().then((n) => {
    const answer =
      n === 0
        ? 0
        : dialog.showMessageBoxSync({
            type: "warning",
            buttons: [tr("Quit"), tr("Cancel")],
            defaultId: 1,
            cancelId: 1,
            message: n === 1 ? tr("A consilium is still running") : tr("Consiliums running: {n}", { n }),
            detail: tr("If you quit now, the agents stop and there will be no report."),
          });
    if (answer !== 0) return;
    quitting = true;
    server?.close();
    app.quit();
  });
});
