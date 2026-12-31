import type { AgentStatus, EvalChoice, EvalForecast, EvalInfo, EvalRun, ResearchDossier, ConnectionMode, Depth, LinksReport, LoggedEvent, Meta, Moderator, PanelDraft, PanelParticipant, ProjectPeek, ProviderModels, ReviewItem, SeriesDetail, SeriesSummary, SessionDetail, SessionSummary, SetupStatus, Space, SpacesInfo, Usage, Decision, Objection, Verdict, PlannedLaunch, SearchResult } from "./types";
import type { PastRun } from "../../src/usage/forecast";
import type { Schedule } from "./schedule";
import type { LineupSeat } from "./lineup";
import { serverError } from "./errors";
import { t } from "./i18n";

async function get<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as T;
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    // The server refuses writes without this header, so other sites cannot post forms here.
    headers: { "content-type": "application/json", "x-consilium": "1" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as T;
}

async function send<T>(method: "PUT" | "DELETE", url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? { "x-consilium": "1" } : { "content-type": "application/json", "x-consilium": "1" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as T;
}

async function errorText(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as { error?: string };
    return serverError(j.error ?? `${res.status}`, t);
  } catch {
    return `${res.status} ${res.statusText}`;
  }
}

const enc = encodeURIComponent;

export interface DecisionFields {
  title: string;
  session?: string | null;
  decidedOn: string;
  expectation: string;
  objection?: Objection | null;
  reviewOn: string;
}
export interface BranchBody {
  afterRound: number;
  note: string;
  rounds: number;
  /** Another line-up; `keep` names a seat of this chat that goes on with its answers. */
  participants?: ({ keep: string; color?: number } | LineupSeat)[];
  moderator?: Moderator;
}

export type LaunchBody = { question: string; panel: string; scenario?: string; rounds?: number; depth?: Depth; earlyStop?: boolean; research?: string[]; anonymous?: boolean; participants?: PanelParticipant[]; moderator?: Moderator; previous?: string[]; files?: string[]; urls?: string[]; upload?: string; demo?: boolean; models?: Record<string, string>; space?: string; spaces?: string[]; repeat?: Schedule; context?: { draft: string; items: { path: string; lines?: { from: number; to: number }; reason?: string }[]; agentNotes?: boolean } };

export const api = {
  meta: () => get<Meta>("/api/meta"),
  usage: () => get<Usage>("/api/usage"),
  sessions: () => get<SessionSummary[]>("/api/sessions"),
  /** In the questions and reports of all sessions. */
  search: (q: string) => get<SearchResult>(`/api/search?q=${enc(q)}`),
  session: (id: string) => get<SessionDetail>(`/api/sessions/${enc(id)}`),
  dossier: (id: string, name: string) => get<ResearchDossier>(`/api/sessions/${enc(id)}/research/${enc(name)}`),
  setup: (opts: { login?: boolean; only?: string[] } = {}) =>
    get<SetupStatus>(`/api/setup?${new URLSearchParams({ ...(opts.login ? { check: "login" } : {}), ...(opts.only?.length ? { only: opts.only.join(",") } : {}) })}`),
  /** Switches a provider between subscription and API key, saves or removes its key (checked first). */
  connect: (provider: string, body: { mode?: ConnectionMode; key?: string; removeKey?: boolean }) => send<AgentStatus>("PUT", `/api/connections/${enc(provider)}`, body),
  saveSetup: (body: { onboarded?: boolean; sessionsDir?: string; allowAgents?: boolean; forecast?: boolean }) =>
    post<{ onboarded: boolean; sessionsDir: string; allowAgents: boolean }>("/api/setup", body),
  start: (body: LaunchBody) =>
    post<{ id: string }>("/api/sessions", body),
  /** Dev builds: how long past runs took. */
  runTimes: () => get<{ runs: PastRun[] }>("/api/forecast"),
  /** Dev builds: past runs with the limits they used. */
  forecast: () => get<{ runs: PastRun[]; apiKey: string[] }>("/api/forecast?limits=1"),
  /** Dev builds: launches put off until a limit resets. */
  planned: () => get<PlannedLaunch[]>("/api/planned"),
  plan: (at: string, request: LaunchBody) => post<PlannedLaunch>("/api/planned", { at, request }),
  cancelPlanned: (id: string) => send<{ removed: boolean }>("DELETE", `/api/planned/${enc(id)}`),
  series: () => get<SeriesSummary[]>("/api/series"),
  seriesDetail: (id: string) => get<SeriesDetail>(`/api/series/${enc(id)}`),
  /** A finished session becomes the first run of a series. */
  repeat: (session: string, schedule: Schedule) => post<SeriesSummary>("/api/series", { session, schedule }),
  updateSeries: (id: string, body: { schedule?: Schedule; state?: SeriesSummary["state"] }) => send<SeriesDetail>("PUT", `/api/series/${enc(id)}`, body),
  runSeries: (id: string) => post<{ id: string }>(`/api/series/${enc(id)}/run`, {}),
  decisions: () => get<Decision[]>("/api/decisions"),
  addDecision: (body: DecisionFields) => post<Decision>("/api/decisions", body),
  /** `verdict: null` makes the decision wait for a check again. */
  updateDecision: (id: string, body: Partial<DecisionFields> & { outcome?: string; verdict?: Verdict | null }) => send<Decision>("PUT", `/api/decisions/${enc(id)}`, body),
  /** Moves the check a month ahead; the text typed so far is kept. */
  postponeDecision: (id: string, outcome: string) => post<Decision>(`/api/decisions/${enc(id)}/postpone`, { outcome }),
  deleteDecision: (id: string) => send<{ removed: boolean }>("DELETE", `/api/decisions/${enc(id)}`),
  spaces: () => get<SpacesInfo>("/api/spaces"),
  addSpace: (body: { path: string; name?: string }) => post<Space>("/api/spaces", body),
  updateSpace: (id: string, body: Partial<Pick<Space, "name" | "selection" | "budgetKb" | "assets" | "agentNotes">>) => send<Space>("PUT", `/api/spaces/${enc(id)}`, body),
  removeSpace: (id: string) => send<{ removed: boolean }>("DELETE", `/api/spaces/${enc(id)}`),
  /** The person's answer to the in-chat context review. */
  approveContext: (id: string, body: { skip: true } | { spaces: { space: string; items: ReviewItem[]; agentNotes?: boolean }[] }) => post<{ started: boolean }>(`/api/sessions/${enc(id)}/context`, body),
  peekProject: (path: string) => get<ProjectPeek>(`/api/context/peek?path=${enc(path)}`),
  models: (provider: string) => get<ProviderModels>(`/api/models?provider=${enc(provider)}`),
  /** A place for files the browser uploads before the session starts. */
  newUpload: () => post<{ id: string }>("/api/uploads", {}),
  async uploadFile(upload: string, rel: string, file: Blob): Promise<void> {
    const res = await fetch(`/api/uploads/${enc(upload)}?path=${enc(rel)}`, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream", "x-consilium": "1" },
      body: file,
    });
    if (!res.ok) throw new Error(await errorText(res));
  },
  async removeUpload(upload: string, rel: string): Promise<void> {
    await fetch(`/api/uploads/${enc(upload)}?path=${enc(rel)}`, { method: "DELETE", headers: { "x-consilium": "1" } });
  },
  /** The sidebar's session menu: rename, pin, move to another space (null = out of spaces). */
  updateSession: (id: string, body: { title?: string; space?: string | null; pinned?: boolean }) => send<SessionSummary>("PUT", `/api/sessions/${enc(id)}`, body),
  /** To the Trash in the desktop app, for good in a browser. */
  deleteSession: (id: string) => send<{ removed: boolean; trashed: boolean }>("DELETE", `/api/sessions/${enc(id)}`),
  stop: (id: string, mode: "summarize" | "cancel") => post<{ stopping: string }>(`/api/sessions/${enc(id)}/stop`, { mode }),
  saveRole: (id: string, body: { title: string; summary?: string; prompt: string; icon?: string }) => send<{ id: string; source: string }>("PUT", `/api/roles/${enc(id)}`, body),
  deleteRole: (id: string) => send<{ removed: boolean }>("DELETE", `/api/roles/${enc(id)}`),
  /** `from`: the panel whose settings outside the form go along. */
  createPanel: (body: PanelDraft & { from?: string }) => post<{ id: string }>("/api/panels", body),
  updatePanel: (id: string, body: PanelDraft) => send<{ id: string }>("PUT", `/api/panels/${enc(id)}`, body),
  deletePanel: (id: string) => send<{ removed: boolean }>("DELETE", `/api/panels/${enc(id)}`),
  importPanel: (yaml: string) => post<{ id: string; name: string }>("/api/panels/import", { yaml }),
  /** Dev builds: the moderator writes the saved session's report again. */
  regenerateReport: (id: string) => post<{ regenerating: boolean }>(`/api/sessions/${enc(id)}/regenerate-report`, {}),
  /** Has the moderator list the key numbers of a report written without a list. */
  listNumbers: (id: string) => post<{ listing: boolean }>(`/api/sessions/${enc(id)}/numbers`, {}),
  /** Puts the result of a number's formula into the report, in the chosen places. */
  fixNumber: (id: string, body: { number: number; text: string; to: string; places: number[] }) => post<{ changed: boolean }>(`/api/sessions/${enc(id)}/numbers/fix`, body),
  /** Brings back the report as the moderator wrote it. */
  restoreNumbers: (id: string) => post<{ changed: boolean }>(`/api/sessions/${enc(id)}/numbers/restore`, {}),
  /** Opens every link the participants cited and records which ones work. */
  checkLinks: (id: string) => post<LinksReport>(`/api/sessions/${enc(id)}/check-links`, {}),
  /** Continue an interrupted consilium from its last finished round. */
  chooseModel: (id: string, body: { seat: string } & ({ provider: string; model?: string } | { skip: true })) => post<{ chosen: boolean }>(`/api/sessions/${enc(id)}/model`, body),
  resume: (id: string) => post<{ resumed: boolean }>(`/api/sessions/${enc(id)}/resume`, {}),
  /** A new session that goes on from `afterRound` of this one under a new condition. */
  branch: (id: string, body: BranchBody) => post<{ id: string }>(`/api/sessions/${enc(id)}/branch`, body),
  note: (id: string, text: string) => post<{ queued: boolean }>(`/api/sessions/${enc(id)}/notes`, { text }),
  evals: () => get<EvalInfo>("/api/evals"),
  evalRun: (id: string) => get<EvalRun>(`/api/evals/${enc(id)}`),
  evalForecast: (set: string, columns: EvalChoice[]) => post<EvalForecast>("/api/evals/forecast", { set, columns }),
  startEval: (set: string, columns: EvalChoice[]) => post<EvalRun>("/api/evals", { set, columns }),
  /** The answer in progress is finished before the run pauses. */
  pauseEval: (id: string) => post<EvalRun>(`/api/evals/${enc(id)}/pause`, {}),
  resumeEval: (id: string) => post<EvalRun>(`/api/evals/${enc(id)}/resume`, {}),
  evalReportUrl: (id: string) => `/api/evals/${enc(id)}/report.md`,
  /** Asks one participant or the moderator after the report; the answer comes over `stream`. */
  ask: (id: string, seat: string, question: string) => post<{ id: string; seat: string }>(`/api/sessions/${enc(id)}/ask`, { seat, question }),
  reportUrl: (id: string) => `/api/sessions/${enc(id)}/report.md`,
  /** The whole session folder as a .zip: transcript, report, materials, dossiers. */
  archiveUrl: (id: string) => `/api/sessions/${enc(id)}/archive.zip`,
  /** Live events after `after`; calls onEvent until the session is saved or the question asked after the report is answered. */
  stream(id: string, after: number, onEvent: (e: LoggedEvent) => void, onEnd: () => void): () => void {
    const es = new EventSource(`/api/sessions/${enc(id)}/events?after=${after}`);
    es.onmessage = (m) => {
      const e = JSON.parse(m.data as string) as LoggedEvent;
      onEvent(e);
      if (["saved", "failed", "followup_answered", "followup_failed"].includes(e.event.type)) {
        es.close();
        onEnd();
      }
    };
    es.addEventListener("end", () => {
      es.close();
      onEnd();
    });
    return () => es.close();
  },
};
