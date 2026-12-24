import { useState } from "preact/hooks";
import type { Schedule } from "../../src/session/schedule.js";
import { DEFAULT_PANEL, type LineupSeat } from "./lineup.js";
import type { Depth, Moderator } from "./types.js";

/** What the person changed in the chosen panel; null = as the panel says. */
interface PanelChoices {
  scenarioId: string | null;
  rounds: number | null;
  depth: Depth | null;
  anonymous: boolean | null;
  earlyStop: boolean | null;
  /** Seat ids with Deep Research on. */
  research: string[] | null;
  lineup: LineupSeat[] | null;
  moderator: Moderator | null;
  /** Chosen models: participant id, or "@moderator"; missing = as the panel says. */
  models: Record<string, string>;
}

/** The unsent question of the home screen. It lives in memory, so another page can be opened and left. */
export interface HomeDraft extends PanelChoices {
  question: string;
  /** DOM nodes of the question field, where the tags of spaces are elements. The tests compile without DOM types. */
  content: object[];
  /** Spaces tagged in the question, by the tags themselves, not by matching the text. */
  tagged: string[];
  previous: { id: string; question: string; title?: string }[];
  /** Ask the same question again on this schedule; null = an ordinary question. */
  repeat: Schedule | null;
  panelId: string;
}

const asPanelSays = (): PanelChoices => ({ scenarioId: null, rounds: null, depth: null, anonymous: null, earlyStop: null, research: null, lineup: null, moderator: null, models: {} });

export const newDraft = (): HomeDraft => ({ question: "", content: [], tagged: [], previous: [], repeat: null, panelId: DEFAULT_PANEL, ...asPanelSays() });

export function clearDraft(d: HomeDraft): void {
  Object.assign(d, newDraft());
}

/** The question stays, but the panel comes with its own line-up and settings. */
export function startWithPanel(d: HomeDraft, panelId: string): void {
  Object.assign(d, asPanelSays(), { panelId });
}

/** useState that starts from the draft and writes every change back to it. */
export function useDraft<K extends keyof HomeDraft>(draft: HomeDraft, key: K): [HomeDraft[K], (v: HomeDraft[K] | ((prev: HomeDraft[K]) => HomeDraft[K])) => void] {
  const [value, setValue] = useState<HomeDraft[K]>(draft[key]);
  return [
    value,
    (v) => {
      draft[key] = typeof v === "function" ? v(draft[key]) : v;
      setValue(() => draft[key]);
    },
  ];
}
