// App updates for the release build: electron-updater reads latest-mac.yml from the latest
// release of the public repo Nuclominus/consilium-app (the "publish" section of the build config),
// offers the new version, downloads its .zip when the person asks, and Squirrel.Mac swaps the app on restart.
// macOS only accepts an update signed with the same Developer ID as the running app.
// The dev build and an unpacked `electron .` run never check.
/* global setTimeout, setInterval */
import { app, autoUpdater as squirrel, dialog, Notification } from "electron";

/** First check right after start, then every few hours while the app stays open. */
const FIRST_CHECK_MS = 1_000;
/** Opened at login, the app can start before the network is up. */
const RETRY_MS = 20_000;
const CHECK_EVERY_MS = 4 * 60 * 60_000;

/**
 * "installing": downloaded, macOS is checking it. "ready": checked, but the restart was put off.
 * @typedef {{ state: "idle" | "checking" | "available" | "downloading" | "installing" | "ready" | "error", version?: string, percent?: number, failed?: boolean }} UpdateState
 * @typedef {{
 *   enabled: boolean,
 *   tr: (en: string, vars?: Record<string, string | number>) => string,
 *   window: () => Electron.BrowserWindow | null,
 *   parent?: () => Electron.BrowserWindow | null,
 *   show: () => void,
 *   running: () => Promise<number>,
 *   beforeInstall: () => void,
 *   onChange: (state: UpdateState) => void,
 * }} UpdaterOptions
 */

/** @param {UpdaterOptions} opts */
export function createUpdater(opts) {
  /** @type {UpdateState} */
  let state = { state: "idle" };
  /** @type {import("electron-updater").AppUpdater | null} */
  let updater = null;
  /** A check the person asked for from the menu answers with a dialog; background checks stay quiet. */
  let manual = false;
  let notified = "";

  /** The person has asked for this version: a check must not change the state any more. */
  const busy = () => state.state === "downloading" || state.state === "installing" || state.state === "ready";

  const set = (next) => {
    state = next;
    opts.onChange(state);
  };

  const box = (options) => {
    const w = opts.parent?.() ?? opts.window();
    return w ? dialog.showMessageBox(w, options) : dialog.showMessageBox(options);
  };

  async function load() {
    if (updater) return updater;
    // CommonJS package: its exports arrive as the default export.
    const { default: pkg } = await import("electron-updater");
    updater = pkg.autoUpdater;
    updater.autoDownload = false;
    // An update that is downloaded but not yet applied installs when the app quits anyway.
    updater.autoInstallOnAppQuit = true;
    updater.allowPrerelease = false;
    updater.logger = null;
    updater.on("checking-for-update", () => !busy() && state.state !== "available" && set({ state: "checking" }));
    updater.on("update-available", (info) => {
      if (busy()) return;
      set({ state: "available", version: info.version });
      if (manual) {
        manual = false;
        void offer(info.version);
      } else notifyAvailable(info.version);
    });
    updater.on("download-progress", (p) => {
      if (state.state === "downloading") set({ ...state, percent: Math.round(p.percent) });
    });
    updater.on("update-not-available", () => {
      if (busy()) return;
      set({ state: "idle" });
      if (manual) {
        manual = false;
        void box({
          type: "info",
          buttons: ["OK"],
          message: opts.tr("Consilium is up to date"),
          detail: opts.tr("Version {version} is the latest.", { version: app.getVersion() }),
        });
      }
    });
    updater.on("update-downloaded", (info) => {
      set({ state: "installing", version: info.version });
    });
    // electron-updater reports "update-downloaded" before Squirrel has checked and unpacked the zip.
    // Restarting closes the local server, so wait for Squirrel: it may still reject the update.
    squirrel.on("update-downloaded", () => {
      if (state.state === "installing") void restart();
    });
    updater.on("error", (err) => {
      // A failed background check is retried at the next one; only a manual check reports it.
      if (state.state === "downloading" || state.state === "installing") set({ state: "available", version: state.version, failed: true });
      else if (state.state === "checking") set({ state: "error" });
      if (manual) {
        manual = false;
        void box({
          type: "warning",
          buttons: ["OK"],
          message: opts.tr("Could not check for updates"),
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    });
    return updater;
  }

  /** One system notification per version, in case the window is in the background. */
  function notifyAvailable(version) {
    if (notified === version || !Notification.isSupported()) return;
    notified = version;
    const w = opts.window();
    if (w && w.isFocused()) return;
    const n = new Notification({
      title: opts.tr("Consilium {version} is available", { version }),
      body: opts.tr("Open Consilium to update."),
    });
    n.on("click", () => opts.show());
    n.show();
  }

  /** The answer to a check from the menu. */
  async function offer(version) {
    const { response } = await box({
      type: "info",
      buttons: [opts.tr("Later"), opts.tr("Update")],
      defaultId: 1,
      cancelId: 0,
      message: opts.tr("Version {version} is available", { version }),
      detail: opts.tr("Consilium downloads the update and restarts on the new version."),
    });
    if (response === 1) await install();
  }

  /** @param {boolean} [byPerson] true when chosen from the menu: the answer comes as a dialog. */
  async function check(byPerson = false) {
    if (!opts.enabled) return;
    if (state.state === "ready") {
      if (byPerson) await install();
      return;
    }
    if (state.state === "checking" || state.state === "downloading" || state.state === "installing") {
      if (byPerson)
        await box({
          type: "info",
          buttons: ["OK"],
          message: state.version ? opts.tr("Version {version} is downloading", { version: state.version }) : opts.tr("Checking for updates…"),
        });
      return;
    }
    manual = byPerson;
    try {
      await (await load()).checkForUpdates();
    } catch {
      // Reported by the "error" event.
    }
  }

  /** Download the offered version and restart into it; restart at once when it is already downloaded. */
  async function install() {
    if (!updater) return;
    if (state.state === "ready") return restart();
    if (state.state !== "available") return;
    manual = false;
    set({ state: "downloading", version: state.version, percent: 0 });
    // A failure is reported by the "error" event.
    updater.downloadUpdate().catch(() => {});
  }

  /** While a consilium runs, ask first, because restarting stops its agents. */
  async function restart() {
    if (!updater) return;
    const n = await opts.running();
    if (n > 0) {
      const { response } = await box({
        type: "warning",
        buttons: [opts.tr("Later"), opts.tr("Restart now")],
        defaultId: 0,
        cancelId: 0,
        message: n === 1 ? opts.tr("A consilium is still running") : opts.tr("Consiliums running: {n}", { n }),
        detail: opts.tr("Restarting now stops the agents, and there will be no report. Later, the update installs when you quit Consilium."),
      });
      if (response !== 1) {
        set({ state: "ready", version: state.version });
        return;
      }
    }
    opts.beforeInstall();
    updater.quitAndInstall(false, true);
  }

  function start() {
    if (!opts.enabled) return;
    setTimeout(() => void check(), FIRST_CHECK_MS);
    setTimeout(() => state.state === "error" && void check(), RETRY_MS);
    setInterval(() => void check(), CHECK_EVERY_MS);
  }

  return { start, check, install, state: () => state, enabled: opts.enabled };
}
