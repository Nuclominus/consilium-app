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

export interface ConsiliumHost {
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
}

declare global {
  interface Window {
    consiliumHost?: ConsiliumHost;
  }
}

export const host: ConsiliumHost = typeof window !== "undefined" ? (window.consiliumHost ?? {}) : {};
