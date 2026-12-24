import type { AgentFactory } from "../agents/factory.js";
import type { ConnectionStore } from "../agents/connections.js";
import type { ProviderId } from "../agents/providers.js";
import type { ConfigDirs } from "../config/load.js";
import type { EvalManager } from "../eval/runner.js";
import type { ContextDraft } from "../project/context.js";
import type { SpaceStore } from "../project/spaces.js";
import type { ProviderModels } from "../setup/setup.js";
import type http from "node:http";
import type { DecisionManager } from "./decisions.js";
import { HttpError } from "./http.js";
import type { SeriesManager } from "./series.js";
import type { SessionManager } from "./sessions.js";
import type { UploadStore } from "./uploads.js";
import type { ProviderRateLimits } from "./usage.js";

export interface ServerOptions {
  sessionsDir: string;
  createAgent: AgentFactory;
  /** Built web UI; defaults to dist/web next to the compiled code. */
  webDir?: string;
  ledger?: string | null;
  configDirs?: ConfigDirs;
  /**
   * Access token. When set, every request needs it: as the `consilium_token` cookie, which
   * `/?token=...` sets once, or as `Authorization: Bearer ...`. A desktop shell can start the
   * server on a random port with its own token and open `/?token=...`.
   */
  token?: string;
  /** Where onboarding state lives; defaults to ~/.config/consilium/settings.json. */
  settingsFile?: string;
  /** Spaces file; ~/.config/consilium/spaces.json by default. */
  spacesFile?: string;
  /** Recurring consiliums; `.schedules.json` in the sessions folder by default. */
  seriesFile?: string;
  /** The decision journal; `.decisions.json` in the sessions folder by default. */
  decisionsFile?: string;
  /** Launches put off until a limit resets (dev builds); `.planned` in the sessions folder by default. */
  plannedDir?: string;
  /** The desktop app may move the sessions folder from the onboarding; `serve -o` keeps its folder. */
  sessionsDirChangeable?: boolean;
  /** Ask the local `codex app-server` for the ChatGPT plan limits (no model call). */
  liveLimits?: boolean;
  /** Model lists for the setup screen; defaults to asking each agent over ACP. */
  listModels?: (provider: ProviderId) => Promise<ProviderModels>;
  /** Connection modes and API keys; the app-wide store by default. */
  connections?: ConnectionStore;
  /**
   * Token for outside agents (the `consilium mcp` bridge), sent as `Authorization: Bearer ...`.
   * It opens only /api/agent/*, and only while the person allows agents in the settings.
   */
  agentToken?: string;
  /** Called when an outside agent starts a consilium (the desktop app shows a notification). */
  onAgentStart?: (s: { id: string; question: string; requestedBy: string }) => void;
  /** Called when an outside agent adds a space (the desktop app refreshes its lists). */
  onAgentChange?: () => void;
  /** Moves a deleted session's folder to the system Trash (desktop app); without it the folder is deleted for good. */
  trash?: (dir: string) => Promise<void>;
  /** Developer tools in the UI, such as writing a report again (the "Consilium Dev" build). */
  devTools?: boolean;
}

/** What every route needs: the options, the managers and the state the routes share. */
export interface ServerContext {
  opts: ServerOptions;
  sessions: SessionManager;
  evals: EvalManager;
  series: SeriesManager;
  decisions: DecisionManager;
  spaces: SpaceStore;
  store: ConnectionStore;
  settingsFile: string;
  ledger: string | null;
  /** Replaced when the sessions folder moves. */
  uploads: UploadStore;
  uploadsReady: Promise<void>;
  drafts: Map<string, ContextDraft>;
  currentLimits: (fresh?: boolean) => Promise<ProviderRateLimits[]>;
}

/** One request, with its path already split and decoded. */
export interface RouteRequest {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  parts: string[];
}

/** Drafts wait for the review screen this long. */
const DRAFT_TTL_MS = 60 * 60_000;

export function takeDraft(drafts: ServerContext["drafts"], id: string): ContextDraft {
  for (const [k, d] of drafts) if (Date.now() - d.createdAt > DRAFT_TTL_MS) drafts.delete(k);
  const d = drafts.get(id);
  if (!d) throw new HttpError(404, "the context draft expired; prepare the context again");
  return d;
}

export async function unreadableConnections(store: ConnectionStore): Promise<{ unreadableConnections?: string }> {
  const file = await store.unreadable();
  return file ? { unreadableConnections: file } : {};
}
