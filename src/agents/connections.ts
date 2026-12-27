import { execFile } from "node:child_process";
import path from "node:path";
import { USER_DIR } from "../config/load.js";
import { environmentReady } from "../process/environment.js";
import { readJsonFile, updateJsonFile } from "../storage/json-file.js";
import type { ProviderId } from "./providers.js";

/**
 * How Consilium reaches a provider:
 * - "subscription": the vendor's own CLI over ACP (or `-p`), signed in to a paid plan;
 * - "api": Consilium calls the vendor's API itself with the user's API key (pay per token).
 */
export type ConnectionMode = "subscription" | "api";

/** Where the key in use comes from. */
export type KeySource = "saved" | "keychain" | "env";

/** Reads one generic password from the user's keychain by service name; null if there is none. */
export type KeychainLookup = (service: string) => Promise<string | null>;

/**
 * macOS login keychain through `/usr/bin/security`. An item the user created with
 * `security add-generic-password -s ANTHROPIC_API_KEY -a "$USER" -w` lists that tool in its
 * access list, so it reads without a prompt; any other item may make macOS ask once.
 * Elsewhere there is no keychain and the lookup finds nothing.
 */
export const macKeychain: KeychainLookup = (service) =>
  process.platform !== "darwin"
    ? Promise.resolve(null)
    : new Promise((resolve) => {
        execFile("/usr/bin/security", ["find-generic-password", "-s", service, "-w"], { timeout: 15_000 }, (err, stdout) => {
          const v = String(stdout ?? "").trim();
          resolve(err || !v ? null : v);
        });
      });

/** Encrypts stored keys. The desktop app passes Electron safeStorage (macOS Keychain). */
export interface KeyCodec {
  /** Name written next to each key, so a key sealed by one codec is never read by another. */
  readonly name: string;
  encrypt(plain: string): string;
  decrypt(sealed: string): string;
}

interface StoredKey {
  codec: string;
  value: string;
  /** Last four characters, so the UI can show which key is saved without decrypting it. */
  tail: string;
  savedAt: string;
}

interface ConnectionsFile {
  modes?: Partial<Record<ProviderId, ConnectionMode>>;
  keys?: Partial<Record<ProviderId, StoredKey>>;
}

export interface ConnectionStatus {
  provider: ProviderId;
  mode: ConnectionMode;
  /** Where the API key comes from: saved in Consilium, the user's keychain item, an environment variable, or none. */
  keySource: KeySource | null;
  /** Last four characters of the key in use. */
  keyTail?: string;
  /** Saved keys are encrypted with the system keychain (desktop app), not stored as plain text. */
  encrypted: boolean;
}

/** Environment variables read when no key is saved, in order. */
export const KEY_ENV: Record<ProviderId, string[]> = {
  claude: ["ANTHROPIC_API_KEY"],
  gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  gpt: ["OPENAI_API_KEY"],
};

/** Where to get a key, for the UI. */
export const KEY_PAGES: Record<ProviderId, string> = {
  claude: "https://platform.claude.com/settings/keys",
  gemini: "https://aistudio.google.com/apikey",
  gpt: "https://platform.openai.com/api-keys",
};

const PLAIN: KeyCodec = { name: "plain", encrypt: (s) => s, decrypt: (s) => s };

/**
 * Connection modes and API keys, in `~/.config/consilium/connections.json` (mode 0600).
 * Keys are sealed with the codec the host provides; without one (CLI, `npm start`) they are
 * stored as plain text in that private file, and an environment variable works as well.
 */
export class ConnectionStore {
  private codec: KeyCodec = PLAIN;
  private env: Record<string, string | undefined>;

  constructor(
    private readonly file = process.env.CONSILIUM_CONNECTIONS || path.join(USER_DIR, "connections.json"),
    env: Record<string, string | undefined> = process.env,
    private readonly keychain: KeychainLookup = macKeychain,
  ) {
    // Copy now: the subscription transports delete these variables from their own child env,
    // never from ours, but a later change to process.env must not change which key is used.
    this.env = Object.fromEntries(Object.values(KEY_ENV).flat().map((k) => [k, env[k]]));
  }

  /**
   * Replaces the environment the key variables are read from. A Dock-launched macOS app gets
   * launchd's bare environment, so the desktop shell reads them from the user's login shell.
   */
  setEnv(env: Record<string, string | undefined>): void {
    this.env = Object.fromEntries(Object.values(KEY_ENV).flat().map((k) => [k, env[k]]));
  }

  setCodec(codec: KeyCodec): void {
    this.codec = codec;
  }

  get encrypted(): boolean {
    return this.codec.name !== PLAIN.name;
  }

  private async read(): Promise<ConnectionsFile> {
    const r = await readJsonFile(this.file);
    return r.state === "ok" ? (r.data as ConnectionsFile) : {};
  }

  private change(edit: (data: ConnectionsFile) => void): Promise<void> {
    return updateJsonFile(
      this.file,
      (raw) => {
        const data = raw as ConnectionsFile;
        edit(data);
        return { data, result: undefined };
      },
      0o600,
    );
  }

  /** The connections file when it exists but cannot be read: every agent then falls back to its defaults. */
  async unreadable(): Promise<string | null> {
    const { state } = await readJsonFile(this.file);
    return state === "damaged" || state === "failed" ? this.file : null;
  }

  async mode(provider: ProviderId): Promise<ConnectionMode> {
    return (await this.read()).modes?.[provider] ?? "subscription";
  }

  async setMode(provider: ProviderId, mode: ConnectionMode): Promise<void> {
    await this.change((data) => void (data.modes = { ...data.modes, [provider]: mode }));
  }

  /**
   * The key to use, first found: saved in Consilium; a keychain item named after the variable
   * (service "ANTHROPIC_API_KEY", ...); the environment variable itself.
   */
  async key(provider: ProviderId): Promise<{ key: string; source: KeySource } | null> {
    await environmentReady();
    const saved = (await this.read()).keys?.[provider];
    if (saved) {
      if (saved.codec !== this.codec.name) throw new Error(`the saved ${provider} API key was sealed by "${saved.codec}" and cannot be read here; save it again`);
      return { key: this.codec.decrypt(saved.value), source: "saved" };
    }
    for (const name of KEY_ENV[provider]) {
      const v = (await this.keychain(name))?.trim();
      if (v) return { key: v, source: "keychain" };
    }
    for (const name of KEY_ENV[provider]) {
      const v = this.env[name]?.trim();
      if (v) return { key: v, source: "env" };
    }
    return null;
  }

  async saveKey(provider: ProviderId, key: string): Promise<void> {
    const clean = key.trim();
    if (!clean) throw new Error("empty key");
    const sealed: StoredKey = { codec: this.codec.name, value: this.codec.encrypt(clean), tail: clean.slice(-4), savedAt: new Date().toISOString() };
    await this.change((data) => void (data.keys = { ...data.keys, [provider]: sealed }));
  }

  async removeKey(provider: ProviderId): Promise<void> {
    if (!(await this.read()).keys?.[provider]) return;
    await this.change((data) => void delete data.keys?.[provider]);
  }

  async status(provider: ProviderId): Promise<ConnectionStatus> {
    const data = await this.read();
    const mode = data.modes?.[provider] ?? "subscription";
    const saved = data.keys?.[provider];
    if (saved) return { provider, mode, keySource: "saved", keyTail: saved.tail, encrypted: saved.codec !== PLAIN.name };
    const found = await this.key(provider).catch(() => null);
    return found ? { provider, mode, keySource: found.source, keyTail: found.key.slice(-4), encrypted: found.source === "keychain" } : { provider, mode, keySource: null, encrypted: false };
  }
}

/** The store the app uses. The desktop shell calls `connections.setCodec(...)` at start. */
export const connections = new ConnectionStore();
