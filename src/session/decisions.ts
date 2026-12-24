import { randomBytes } from "node:crypto";
import { readJsonFile, updateJsonFile } from "../storage/json-file.js";
import type { Day } from "./decision-dates.js";

export type Verdict = "true" | "partly" | "false";

/** Who argued against the decision. Role and stance are kept as text, so they outlive the report. */
export interface Objection {
  /** The participant's id in the report's session; absent for a name typed by hand. */
  seat?: string;
  role: string;
  stance?: string;
  /** The participant's place in the panel, which gives its colour. */
  index?: number;
  text: string;
}

/** What the person decided after a report, and how it turned out. */
export interface Decision {
  id: string;
  createdAt: string;
  title: string;
  /** The question and title are copied: the decision stays readable when the session is deleted. */
  report?: { id: string; question: string; title?: string };
  decidedOn: Day;
  expectation: string;
  objection?: Objection;
  reviewOn: Day;
  /** The review day a reminder was already shown for. */
  remindedFor?: Day;
  outcome?: string;
  verdict?: Verdict;
  reviewedOn?: Day;
}

export const newDecisionId = (): string => `decision-${randomBytes(6).toString("hex")}`;

/** Decisions in one JSON file. */
export class DecisionStore {
  constructor(readonly file: string) {}

  async list(): Promise<Decision[]> {
    const r = await readJsonFile(this.file);
    if (r.state === "failed") throw r.error;
    return r.state === "ok" ? decisionsIn(r.data) : [];
  }

  change<T>(edit: (all: Decision[]) => { all: Decision[]; result: T }): Promise<T> {
    return updateJsonFile(this.file, (now) => {
      const { all, result } = edit(decisionsIn(now));
      return { data: { ...now, decisions: all }, result };
    });
  }
}

const decisionsIn = (v: { decisions?: unknown }): Decision[] => (Array.isArray(v.decisions) ? (v.decisions as Decision[]).filter((d) => d && typeof d.id === "string" && typeof d.title === "string" && typeof d.reviewOn === "string") : []);
