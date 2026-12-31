/**
 * What the page may get from the desktop shell (desktop/preload.cjs). In a plain browser none
 * of it exists: files are uploaded, and paths or links are typed in.
 */
/** Where the desktop app's own update stands: "installing" means downloaded and being checked by macOS, "ready" means the restart was put off. */
export interface UpdateState {
  state: "idle" | "checking" | "available" | "downloading" | "installing" | "ready" | "error";
  version?: string;
  percent?: number;
  /** The last attempt to download or install this version failed. */
  failed?: boolean;
}

/** One line of a native menu; without `id` it does nothing. */
export interface NativeMenuItem {
  id?: string;
  label?: string;
  type?: "separator";
  enabled?: boolean;
  checked?: boolean;
  /** Tooltip. */
  hint?: string;
  submenu?: NativeMenuItem[];
}

/** A speech model as src/voice/voice.ts reports it; `bytes` while downloading, `reason` when it failed or cannot run here. */
export interface VoiceModelStatus {
  id: "parakeet" | "tinyasr";
  size: number;
  state: "none" | "unavailable" | "downloading" | "preparing" | "ready" | "failed";
  bytes?: number;
  reason?: "macos" | "chip" | "network" | "space" | "damaged" | "disk" | "start";
}

export interface VoiceStatus {
  models: VoiceModelStatus[];
  /** The model that recognizes speech; null while dictation is off. */
  active: VoiceModelStatus["id"] | null;
  /** The person's own terms; `heard` is how they are misheard, separated by commas. */
  terms: VoiceTerm[];
  /** Files of Whisper, which TinyASR replaced; null when there are none. */
  retired: { bytes: number } | null;
}

export interface VoiceTerm {
  term: string;
  heard?: string;
}

export interface VoiceHost {
  /** Null when this build has no speech recognition. */
  status: () => Promise<VoiceStatus | null>;
  onStatus: (listener: (status: VoiceStatus) => void) => () => void;
  download: (id: VoiceModelStatus["id"]) => Promise<void>;
  cancel: (id: VoiceModelStatus["id"]) => Promise<void>;
  remove: (id: VoiceModelStatus["id"]) => Promise<void>;
  removeRetired: () => Promise<void>;
  choose: (id: VoiceModelStatus["id"]) => Promise<void>;
  setTerms: (terms: VoiceTerm[]) => Promise<void>;
  /**
   * Takes the microphone for this page: one recording at a time in the whole app. "allowed" when macOS has
   * just asked the person and they agreed: nothing is recorded until they start again.
   */
  begin: () => Promise<"ok" | "off" | "busy" | "denied" | "allowed">;
  /** Speech (16 kHz, mono) to text; "" when nobody spoke. `search` leaves out the full stop. */
  transcribe: (samples: Float32Array, search: boolean) => Promise<string>;
  /** Gives the microphone back. */
  end: () => void;
  openMicrophoneSettings: () => Promise<void>;
}

export interface ConsiliumHost {
  /** Dictation (desktop app on macOS). */
  voice?: VoiceHost;
  /** Shows a macOS menu at a point of the page; the picked item's id, or null. */
  popupMenu?: (items: NativeMenuItem[], at: { x: number; y: number }) => Promise<string | null>;
  /** Opens the settings window (one for the whole app), on a section if given. */
  openSettings?: (section?: string) => Promise<void>;
  /** From the settings window: opens a page in the main window. */
  openPage?: (path: string) => Promise<void>;
  /** From the settings window: something the main window shows has changed on the server. */
  settingsChanged?: () => void;
  /** The settings window changed something this page shows; returns an unsubscribe function. */
  onSettingsChanged?: (listener: () => void) => () => void;
  /** Shows the sessions folder in Finder. */
  revealSessionsDir?: () => Promise<boolean>;
  /** Asks for updates now; the app shows the answer. Absent where it cannot update itself. */
  checkForUpdates?: () => Promise<boolean>;
  /** Native file/folder picker; returns absolute paths. */
  pickPaths?: (opts: { files: boolean; folders: boolean }) => Promise<string[]>;
  /** Path of a dropped File (Electron), so it is read in place instead of uploaded. */
  pathForFile?: (file: File) => string | null;
  /** Asks where to save and prints the page to PDF there (print stylesheet: the report alone); the saved path, or null if cancelled. */
  exportPdf?: (name: string) => Promise<string | null>;
  /** Shows a session's folder in Finder, or a file inside it (e.g. "research/analyst.md"); false if it is gone. */
  revealSession?: (id: string, file?: string) => Promise<boolean>;
  /** Opens a Deep Research dossier in its own app window (or brings that window forward). */
  openDossier?: (id: string, name: string) => Promise<boolean>;
  /** Shows a space's project folder in Finder; false if the space or its folder is gone. */
  revealSpace?: (id: string) => Promise<boolean>;
  /** Opens one of the onboarding's install or sign-in commands in Terminal (the app checks it is one of them). */
  openTerminal?: (command: string) => Promise<boolean>;
  /** The desktop app asks the page to show another address; returns an unsubscribe function. */
  onNavigate?: (listener: (pathname: string) => void) => () => void;
  /** The session list changed outside the page (an agent started a consilium over MCP). */
  onSessionsChanged?: (listener: () => void) => () => void;
  /** App update state (null outside the release build's window). */
  updateState?: () => Promise<UpdateState | null>;
  /** Downloads the offered update and restarts into it; the app asks before the restart while a consilium runs. */
  installUpdate?: () => Promise<void>;
  /** The update state changed; returns an unsubscribe function. */
  onUpdate?: (listener: (state: UpdateState) => void) => () => void;
  /** Tells the desktop shell the interface language, so its menus, dialogs and notifications follow it. */
  setLanguage?: (lang: "uk" | "en") => void;
  /** View settings the desktop app keeps across restarts, as they were when the page loaded (web/src/viewSettings.ts). */
  viewSettings?: Record<string, string>;
  /** Saves one of them; null removes it. */
  saveViewSetting?: (key: string, value: string | null) => void;
  /** Another window saved one of them; returns an unsubscribe function. */
  onViewSetting?: (listener: (key: string, value: string | null) => void) => () => void;
  /** Whether the app opens at login (macOS); null when this build cannot. "blocked": turned on here, but not allowed in System Settings. */
  openAtLogin?: () => Promise<boolean | "blocked" | null>;
  setOpenAtLogin?: (on: boolean) => Promise<boolean | "blocked" | null>;
  /** Set by the desktop shell: "darwin" on macOS. */
  platform?: string;
  /** The macOS version, for the bug report. */
  systemVersion?: string;
  /** The page zoom of the desktop window. */
  zoom?: () => number;
}

declare global {
  interface Window {
    consiliumHost?: ConsiliumHost;
  }
}

export const host: ConsiliumHost = typeof window !== "undefined" ? (window.consiliumHost ?? {}) : {};
