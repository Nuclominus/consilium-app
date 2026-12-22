import { scores } from "./score.js";
import type { EvalRun } from "./types.js";

const TEXT = {
  uk: { title: "Оцінка", results: "Результати", column: "Хто відповідав", accuracy: "Точність", time: "Середній час", tokens: "Токени", limits: "5-годинний ліміт", dropped: "Вибули", failed: "Без результату", questions: "Питання", reference: "Еталон", min: "хв", s: "с", correct: "правильно", wrong: "неправильно", noResult: "без результату", pending: "ще не запускали", unfinished: "Прогін не завершено, числа попередні.", started: "Початок", judge: "перевірив агент" },
  en: { title: "Evaluation", results: "Results", column: "Who answered", accuracy: "Accuracy", time: "Average time", tokens: "Tokens", limits: "5-hour limit", dropped: "Dropped out", failed: "No result", questions: "Questions", reference: "Reference", min: "min", s: "s", correct: "correct", wrong: "wrong", noResult: "no result", pending: "not run yet", unfinished: "The run is not finished, the numbers are preliminary.", started: "Started", judge: "checked by an agent" },
};

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const cell = (s: string) => oneLine(s).replace(/\|/g, "\\|");

export function evalReport(run: EvalRun): string {
  const t = run.set.language === "en" ? TEXT.en : TEXT.uk;
  const time = (ms: number | null) => (ms === null ? "–" : ms < 60_000 ? `${Math.round(ms / 1000)} ${t.s}` : `${(ms / 60_000).toFixed(1)} ${t.min}`);
  const byId = new Map(scores(run).map((s) => [s.column, s]));
  const status = { correct: t.correct, wrong: t.wrong, failed: t.noResult, pending: t.pending, running: t.pending };
  const lines = [
    `# ${t.title}: ${oneLine(run.set.name)}`,
    "",
    `${t.started}: ${run.startedAt}`,
    "",
    ...(run.status === "done" ? [] : [t.unfinished, ""]),
    `## ${t.results}`,
    "",
    `| ${[t.column, t.accuracy, t.time, t.tokens, t.limits, t.dropped, t.failed].join(" | ")} |`,
    "|---|---:|---:|---:|---|---:|---:|",
    ...run.columns.map((c) => {
      const s = byId.get(c.id)!;
      const limits = s.limits.map((l) => `${l.provider} ${l.points}%`).join(", ") || "–";
      return `| ${[cell(c.name), s.accuracy === null ? "–" : `${s.accuracy}% (${s.correct}/${s.graded})`, time(s.avgMs), String(s.tokens), limits, String(s.dropped), String(s.failed)].join(" | ")} |`;
    }),
    "",
    `## ${t.questions}`,
  ];
  run.questions.forEach((q, i) => {
    lines.push("", `### ${i + 1}. ${oneLine(q.question)}`, "", `**${t.reference}:** ${oneLine(q.answer)}`, "");
    for (const c of run.columns) {
      const x = run.cells.find((y) => y.column === c.id && y.question === q.id)!;
      const note = [x.reason ? `${oneLine(x.reason)} (${t.judge}: ${x.judge})` : "", x.error ? oneLine(x.error) : ""].filter(Boolean).join(" ");
      lines.push(`- **${oneLine(c.name)}**, ${status[x.status]}${x.answer ? `: ${oneLine(x.answer)}` : ""}${note ? `. ${note}` : ""}`);
    }
  });
  return lines.join("\n") + "\n";
}
