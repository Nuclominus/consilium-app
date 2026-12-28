import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  updater: null as unknown as EventEmitter & { autoDownload?: boolean; checkForUpdates: () => Promise<void> },
  native: null as unknown as EventEmitter,
  box: vi.fn(),
  notifications: [] as { title: string }[],
}));

vi.mock("electron", () => ({
  app: { getVersion: () => "1.0.0" },
  dialog: { showMessageBox: fake.box },
  Notification: class extends EventEmitter {
    static isSupported = () => true;
    constructor(options: { title: string }) {
      super();
      fake.notifications.push(options);
    }
    show() {}
  },
  get autoUpdater() {
    return fake.native;
  },
}));
vi.mock("electron-updater", () => ({
  default: {
    get autoUpdater() {
      return fake.updater;
    },
  },
}));

// @ts-expect-error -- a plain script without types
import { createUpdater } from "../desktop/updater.mjs";

let latest: string;
let running: number;
let beforeInstall: ReturnType<typeof vi.fn>;
let quitAndInstall: ReturnType<typeof vi.fn>;
let downloadUpdate: ReturnType<typeof vi.fn>;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const create = () =>
  createUpdater({
    enabled: true,
    tr: (en: string, vars: Record<string, string> = {}) => en.replace(/\{(\w+)\}/g, (_m, k: string) => String(vars[k])),
    window: () => null,
    show: () => {},
    running: () => Promise.resolve(running),
    beforeInstall,
    onChange: () => {},
  });

beforeEach(() => {
  latest = "1.1.0";
  running = 0;
  beforeInstall = vi.fn();
  quitAndInstall = vi.fn();
  downloadUpdate = vi.fn(() => Promise.resolve([]));
  fake.native = new EventEmitter();
  fake.updater = Object.assign(new EventEmitter(), {
    quitAndInstall,
    downloadUpdate,
    checkForUpdates: async () => {
      fake.updater.emit("checking-for-update");
      fake.updater.emit(latest === "1.0.0" ? "update-not-available" : "update-available", { version: latest });
    },
  });
  fake.box.mockReset().mockResolvedValue({ response: 0 });
  fake.notifications.length = 0;
});

/** The zip is on disk, and then macOS has checked and staged it. */
async function finishDownload() {
  fake.updater.emit("update-downloaded", { version: latest });
  fake.native.emit("update-downloaded");
  await settle();
}

describe("app updater", () => {
  it("offers a new version before downloading it", async () => {
    const u = create();
    await u.check();
    expect(u.state()).toEqual({ state: "available", version: "1.1.0" });
    expect(fake.updater.autoDownload).toBe(false);
    expect(downloadUpdate).not.toHaveBeenCalled();
    expect(fake.notifications.map((n) => n.title)).toEqual(["Consilium 1.1.0 is available"]);
  });

  it("announces the same version once", async () => {
    const u = create();
    await u.check();
    await u.check();
    expect(fake.notifications).toHaveLength(1);
  });

  it("downloads on request, reports the percentage, then restarts without another click", async () => {
    const u = create();
    await u.check();
    await u.install();
    await u.install();
    expect(downloadUpdate).toHaveBeenCalledTimes(1);
    expect(u.state()).toEqual({ state: "downloading", version: "1.1.0", percent: 0 });
    fake.updater.emit("download-progress", { percent: 41.6 });
    expect(u.state().percent).toBe(42);
    await finishDownload();
    expect(beforeInstall).toHaveBeenCalledTimes(1);
    expect(quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it("keeps the app working until macOS has accepted the downloaded update", async () => {
    const u = create();
    await u.check();
    await u.install();
    fake.updater.emit("update-downloaded", { version: "1.1.0" });
    await settle();
    expect(u.state()).toEqual({ state: "installing", version: "1.1.0" });
    expect(beforeInstall).not.toHaveBeenCalled();
    fake.updater.emit("error", new Error("bad signature"));
    expect(u.state()).toEqual({ state: "available", version: "1.1.0", failed: true });
    expect(beforeInstall).not.toHaveBeenCalled();
  });

  it("asks before restarting over a running consilium, and keeps the update for later", async () => {
    running = 1;
    const u = create();
    await u.check();
    await u.install();
    await finishDownload();
    expect(fake.box).toHaveBeenCalledTimes(1);
    expect(quitAndInstall).not.toHaveBeenCalled();
    expect(u.state()).toEqual({ state: "ready", version: "1.1.0" });
    running = 0;
    await u.install();
    expect(quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it("offers the version again after a failed download", async () => {
    const u = create();
    await u.check();
    downloadUpdate.mockImplementationOnce(async () => {
      fake.updater.emit("error", new Error("offline"));
      throw new Error("offline");
    });
    await u.install();
    await settle();
    expect(u.state()).toEqual({ state: "available", version: "1.1.0", failed: true });
    await u.install();
    expect(downloadUpdate).toHaveBeenCalledTimes(2);
    expect(u.state().state).toBe("downloading");
  });

  it("keeps the offer when a later background check fails, and follows a newer release", async () => {
    const u = create();
    await u.check();
    fake.updater.emit("checking-for-update");
    fake.updater.emit("error", new Error("offline"));
    expect(u.state()).toEqual({ state: "available", version: "1.1.0" });
    latest = "1.2.0";
    await u.check();
    expect(u.state()).toEqual({ state: "available", version: "1.2.0" });
  });

  it("does not drop a running download when a check answers late", async () => {
    const u = create();
    await u.check();
    await u.install();
    fake.updater.emit("update-available", { version: "1.1.0" });
    expect(u.state().state).toBe("downloading");
  });

  it("answers a check from the menu with an offer that starts the download", async () => {
    fake.box.mockResolvedValue({ response: 1 });
    const u = create();
    await u.check(true);
    await settle();
    expect(fake.box.mock.calls[0]![0].message).toBe("Version 1.1.0 is available");
    expect(fake.notifications).toHaveLength(0);
    expect(downloadUpdate).toHaveBeenCalledTimes(1);
  });

  describe("on its own", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it("offers a new version within seconds of the start", async () => {
      const u = create();
      u.start();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(u.state()).toEqual({ state: "available", version: "1.1.0" });
    });

    it("checks again soon when the network was not up yet at the start", async () => {
      const online = fake.updater.checkForUpdates;
      fake.updater.checkForUpdates = async () => {
        fake.updater.emit("checking-for-update");
        fake.updater.emit("error", new Error("offline"));
        throw new Error("offline");
      };
      const u = create();
      u.start();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(u.state()).toEqual({ state: "error" });
      fake.updater.checkForUpdates = online;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(u.state()).toEqual({ state: "available", version: "1.1.0" });
    });

    it("does not repeat a first check that got an answer", async () => {
      latest = "1.0.0";
      const check = vi.spyOn(fake.updater, "checkForUpdates");
      create().start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(check).toHaveBeenCalledTimes(1);
    });
  });
});
