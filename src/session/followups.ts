import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ConsiliumResult } from "../orchestrator/orchestrator.js";
import { MODERATOR, type FollowUp } from "../orchestrator/followup.js";
import { withChartTables } from "../report/chart.js";

export const FOLLOWUPS_FILE = "followups.json";

/** The questions asked after the report, oldest first; empty when there are none. */
export async function readFollowUps(dir: string): Promise<FollowUp[]> {
  try {
    const data = JSON.parse(await readFile(path.join(dir, FOLLOWUPS_FILE), "utf8")) as { items?: FollowUp[] };
    return data.items ?? [];
  } catch {
    return [];
  }
}

export async function writeFollowUps(dir: string, items: FollowUp[]): Promise<void> {
  const file = path.join(dir, FOLLOWUPS_FILE);
  await writeFile(`${file}.tmp`, JSON.stringify({ version: 1, items }, null, 2));
  await rename(`${file}.tmp`, file);
}

/** The report.md section with the answered questions; "" when nothing was answered. */
export function followUpSection(items: FollowUp[], result: ConsiliumResult): string {
  const answered = items.filter((f) => f.answer);
  if (!answered.length) return "";
  const who = (id: string) => {
    if (id === MODERATOR) return "Модератор";
    const s = result.seats.find((x) => x.id === id);
    return s ? `Учасник ${s.label} (${s.role.title})` : id;
  };
  const parts = answered.map((f) => `### ${who(f.seat)}\n\n> ${f.question.trim().split("\n").join("\n> ")}\n\n${f.answer!.trim()}\n`);
  return withChartTables(["", "---", "", "## Уточнення після звіту", "", ...parts].join("\n"));
}

/** Where the app's own sections begin in report.md, right after the moderator's text (src/session/report.ts). */
const AFTER_BODY = ["\n---\n\n## Контекст проєкту", "\n---\n\n## Додаток: фінальні позиції учасників"];

/** report.md with the clarifications right after the moderator's text; the saved file keeps the report as it was written. */
export function withFollowUps(report: string, items: FollowUp[], result: ConsiliumResult): string {
  const section = followUpSection(items, result);
  if (!section) return report;
  const at = AFTER_BODY.map((m) => report.lastIndexOf(m)).filter((i) => i >= 0);
  const cut = at.length ? Math.min(...at) : report.length;
  return `${report.slice(0, cut).trimEnd()}\n${section}${report.slice(cut)}`;
}
