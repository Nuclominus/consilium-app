/* global process, URL */
import { ipcMain, net, session, shell, systemPreferences } from "electron";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const MIC_SETTINGS = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";
const MODELS = new Set(["parakeet", "tinyasr"]);

export function createMicrophone() {
  let owner = null;
  let forget = () => {};
  const release = (page) => {
    if (owner !== page) return;
    owner = null;
    forget();
  };
  return {
    owns: (page) => owner === page,
    release,
    take(page) {
      if (owner) return false;
      owner = page;
      const gone = () => release(page);
      const events = ["destroyed", "render-process-gone", "did-navigate"];
      for (const e of events) page.once(e, gone);
      forget = () => {
        for (const e of events) page.removeListener(e, gone);
      };
      return true;
    },
  };
}

/** With no handler Electron grants every permission to every page. */
export function pagePermissions(origin, microphone) {
  const ours = (url) => {
    try {
      return new URL(url).origin === origin();
    } catch {
      return false;
    }
  };
  return {
    request(page, permission, done, details) {
      if (!ours(details.requestingUrl)) return done(false);
      if (permission !== "media") return done(true);
      const kinds = details.mediaTypes ?? [];
      done(microphone.owns(page) && kinds.length === 1 && kinds[0] === "audio");
    },
    check(_page, permission, requestingOrigin, details) {
      return ours(requestingOrigin) && (permission !== "media" || details.mediaType === "audio");
    },
  };
}

/**
 * @param {{ load: (rel: string) => Promise<any>, dir: string, helpersDir: string, origin: () => string | undefined, fromPage: (event: any) => boolean, broadcast: (channel: string, ...args: unknown[]) => void }} o
 */
export function createDesktopVoice({ load, dir, helpersDir, origin, fromPage, broadcast }) {
  const microphone = createMicrophone();
  const possible = process.platform === "darwin" && ["consilium-parakeet", "consilium-tinyasr"].every((f) => existsSync(path.join(helpersDir, f)));
  let voice = null;
  const models = () =>
    (voice ??= load("dist/voice/voice.js").then(
      ({ Voice }) =>
        new Voice({
          dir,
          helpersDir,
          mac: { version: process.getSystemVersion(), arch: process.arch },
          caches: path.join(os.homedir(), "Library", "Caches"),
          // Chromium's network follows the system proxy; its cache would keep a second copy of the model.
          fetch: (url, init) => net.fetch(url, { ...init, cache: "no-store", credentials: "omit" }),
          onChange: (status) => broadcast("consilium:voice-status", status),
        }),
    ));

  const allowed = pagePermissions(origin, microphone);
  session.defaultSession.setPermissionRequestHandler(allowed.request);
  session.defaultSession.setPermissionCheckHandler(allowed.check);

  ipcMain.handle("consilium:voice-status", async (event) => (possible && fromPage(event) ? (await models()).status() : null));
  for (const action of ["download", "cancel", "remove", "choose"]) {
    ipcMain.handle(`consilium:voice-${action}`, async (event, id) => {
      if (possible && fromPage(event) && MODELS.has(id)) await (await models())[action](id);
    });
  }
  ipcMain.handle("consilium:voice-remove-retired", async (event) => {
    if (possible && fromPage(event)) await (await models()).removeRetired();
  });
  ipcMain.handle("consilium:voice-terms", async (event, terms) => {
    if (possible && fromPage(event)) await (await models()).setTerms(terms);
  });
  ipcMain.handle("consilium:voice-begin", async (event) => {
    if (!possible || !fromPage(event)) return "off";
    const v = await models();
    if (!(await v.status()).active) return "off";
    const access = systemPreferences.getMediaAccessStatus("microphone");
    // The system's question takes the focus and the held key away: the recording starts with the next press.
    if (access === "not-determined") return (await systemPreferences.askForMediaAccess("microphone").catch(() => false)) ? "allowed" : "denied";
    if (access !== "granted") return "denied";
    if (!microphone.take(event.sender)) return "busy";
    v.warmUp().catch(() => {});
    return "ok";
  });
  ipcMain.handle("consilium:voice-transcribe", async (event, samples, search) => {
    if (!fromPage(event) || !microphone.owns(event.sender) || !(samples instanceof Float32Array)) throw new Error("this page is not dictating");
    return (await models()).transcribe(samples, { search: search === true });
  });
  ipcMain.on("consilium:voice-end", (event) => microphone.release(event.sender));
  ipcMain.handle("consilium:voice-microphone-settings", async (event) => {
    if (fromPage(event)) await shell.openExternal(MIC_SETTINGS);
  });

  return { close: () => void voice?.then((v) => v.close()) };
}
