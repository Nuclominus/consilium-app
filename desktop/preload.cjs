// Runs in the sandboxed page before the web UI: the only bridge to the desktop.
/* global require, process */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- a sandboxed preload must be CommonJS
const { contextBridge, ipcRenderer, webFrame, webUtils } = require("electron");

contextBridge.exposeInMainWorld("consiliumHost", {
  platform: process.platform,
  /** The macOS version, such as "15.2" (the page's user agent always says 10.15.7). */
  systemVersion: process.getSystemVersion(),
  /** How much the page is zoomed (View › Zoom In), 1 for not at all: the window buttons do not zoom with it. */
  zoom: () => webFrame.getZoomFactor(),
  /** The interface language, so the app's menu, dialogs and notifications follow the page. */
  setLanguage: (lang) => ipcRenderer.send("consilium:lang", lang),
  /** The page's view settings (theme, language, sidebar) as they were when it loaded, and a way to save one. */
  viewSettings: ipcRenderer.sendSync("consilium:view-settings"),
  saveViewSetting: (key, value) => ipcRenderer.send("consilium:save-view-setting", key, value),
  /** Another window (a dossier, the main one) saved a view setting. */
  onViewSetting: (listener) => {
    const handler = (_event, key, value) => listener(key, value);
    ipcRenderer.on("consilium:view-setting", handler);
    return () => ipcRenderer.removeListener("consilium:view-setting", handler);
  },
  /** A macOS menu at a point of the page; resolves to the picked item's id, or null. */
  popupMenu: (items, at) => ipcRenderer.invoke("consilium:popup-menu", items, at),
  /** The settings window: opening it, and from it opening a page of the main window or telling that one to look again. */
  openSettings: (section) => ipcRenderer.invoke("consilium:settings", section),
  openPage: (pathname) => ipcRenderer.invoke("consilium:open-page", pathname),
  settingsChanged: () => ipcRenderer.send("consilium:settings-changed"),
  onSettingsChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("consilium:settings-changed", handler);
    return () => ipcRenderer.removeListener("consilium:settings-changed", handler);
  },
  revealSessionsDir: () => ipcRenderer.invoke("consilium:reveal-sessions-dir"),
  /** Asks for updates now; false when this build cannot update itself. */
  checkForUpdates: () => ipcRenderer.invoke("consilium:update-check"),
  /** Native file/folder picker: absolute paths on this Mac. */
  pickPaths: (opts) => ipcRenderer.invoke("consilium:pick", opts),
  /** Saves the page as a PDF (the print stylesheet: the report alone) where the user chooses; resolves to the path or null. */
  exportPdf: (name) => ipcRenderer.invoke("consilium:pdf", name),
  /** Shows a session's folder in Finder, or a file inside it. */
  revealSession: (id, file) => ipcRenderer.invoke("consilium:reveal", id, file),
  /** Opens a Deep Research dossier in its own window. */
  openDossier: (id, name) => ipcRenderer.invoke("consilium:dossier", id, name),
  revealSpace: (id) => ipcRenderer.invoke("consilium:reveal-space", id),
  /** Opens an onboarding install or sign-in command in Terminal. */
  openTerminal: (command) => ipcRenderer.invoke("consilium:terminal", command),
  /** The app asks the page to show another address (a notification was clicked, a menu item chosen). */
  onNavigate: (listener) => {
    const handler = (_event, pathname) => typeof pathname === "string" && pathname.startsWith("/") && listener(pathname);
    ipcRenderer.on("consilium:navigate", handler);
    return () => ipcRenderer.removeListener("consilium:navigate", handler);
  },
  /** The session list changed outside the page (an agent started a consilium over MCP). */
  onSessionsChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("consilium:sessions-changed", handler);
    return () => ipcRenderer.removeListener("consilium:sessions-changed", handler);
  },
  /** App updates: the current state, a listener for changes, and "Update" (download, then restart). */
  updateState: () => ipcRenderer.invoke("consilium:update-state"),
  installUpdate: () => ipcRenderer.invoke("consilium:update-install"),
  onUpdate: (listener) => {
    const handler = (_event, state) => state && typeof state === "object" && listener(state);
    ipcRenderer.on("consilium:update", handler);
    return () => ipcRenderer.removeListener("consilium:update", handler);
  },
  /** Dictation: the speech models, and the microphone for one page at a time (desktop/voice.mjs). */
  voice: {
    status: () => ipcRenderer.invoke("consilium:voice-status"),
    onStatus: (listener) => {
      const handler = (_event, status) => status && listener(status);
      ipcRenderer.on("consilium:voice-status", handler);
      return () => ipcRenderer.removeListener("consilium:voice-status", handler);
    },
    download: (id) => ipcRenderer.invoke("consilium:voice-download", id),
    cancel: (id) => ipcRenderer.invoke("consilium:voice-cancel", id),
    remove: (id) => ipcRenderer.invoke("consilium:voice-remove", id),
    removeRetired: () => ipcRenderer.invoke("consilium:voice-remove-retired"),
    choose: (id) => ipcRenderer.invoke("consilium:voice-choose", id),
    setTerms: (terms) => ipcRenderer.invoke("consilium:voice-terms", terms),
    begin: () => ipcRenderer.invoke("consilium:voice-begin"),
    transcribe: (samples, search) => ipcRenderer.invoke("consilium:voice-transcribe", samples, search === true),
    end: () => ipcRenderer.send("consilium:voice-end"),
    openMicrophoneSettings: () => ipcRenderer.invoke("consilium:voice-microphone-settings"),
  },
  /** "Open at login": true, false, "blocked" (not allowed in System Settings) or null when this build cannot. */
  openAtLogin: () => ipcRenderer.invoke("consilium:open-at-login"),
  setOpenAtLogin: (on) => ipcRenderer.invoke("consilium:set-open-at-login", on === true),
  /** Path of a dropped file or folder, so it is read in place instead of uploaded. */
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || null;
    } catch {
      return null;
    }
  },
});
