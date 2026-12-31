import type { Panel, Scenario } from "../config/schema.js";
import { originOf, type Material } from "../materials/materials.js";
import type { BranchLineup, BranchOrigin, ConsiliumResult } from "../orchestrator/orchestrator.js";
import { kb } from "../project/indexer.js";
import type { ProjectPack } from "../project/pack.js";
import { stripJsonBlock } from "../prompts/position.js";
import { withChartTables } from "../report/chart.js";

const PROVIDER_NAMES: Record<string, string> = { claude: "Claude", gemini: "Gemini", gpt: "GPT" };

export function renderReport(args: { question: string; panel: Panel; materials: Material[]; result: ConsiliumResult; scenario?: Scenario; packs?: ProjectPack[]; parent?: BranchOrigin }): string {
  const packs = args.packs ?? [];
  const { result, panel } = args;
  const own = args.materials.filter((m) => originOf(m) !== "project");
  const durationS = Math.round((Date.parse(result.finishedAt) - Date.parse(result.startedAt)) / 1000);
  const critiqueRounds = Math.max(0, result.rounds.length - 1);
  const turnsBySeat = new Map<string, number>();
  for (const t of result.turns) turnsBySeat.set(t.seat, (turnsBySeat.get(t.seat) ?? 0) + 1);

  const seatRows = result.seats
    .map((s) => {
      const d = result.dropped.find((x) => x.seat === s.id);
      const stance = s.stance ? ` (${args.scenario?.stances[s.stance]?.title ?? s.stance})` : "";
      return `| ${s.label} | ${s.role.title}${stance} | ${PROVIDER_NAMES[s.provider]}${modelNote(s)} | ${s.transport} | ${turnsBySeat.get(s.id) ?? 0} | ${d ? `вибув: ${d.reason}` : "так"} |`;
    })
    .join("\n");

  const header = [
    `# Консиліум: ${oneLine(result.title ?? args.question)}`,
    "",
    `> ${args.question.trim().split("\n").join("\n> ")}`,
    "",
    args.parent ? `- Гілка від раунду ${args.parent.afterRound + 1} сесії ${args.parent.id}${args.parent.note ? `, нова умова: ${args.parent.note.trim().replace(/\s*\n\s*/g, " ")}` : ""}` : null,
    lineupLine(result, args.parent?.lineup),
    `- Панель: ${panel.name}`,
    `- Сценарій: ${args.scenario?.title ?? panel.scenario}`,
    `- Модератор: ${PROVIDER_NAMES[result.moderator.provider]}${modelNote(result.moderator)}${result.moderator.usedFallback ? ` (резервний${result.moderator.startError ? `, основний не запустився: ${oneLine(result.moderator.startError)}` : ""})` : ""}`,
    `- Раундів критики: ${critiqueRounds} з ${panel.rounds.critique}${result.stoppedEarly ? `, модератор зупинив після раунду ${result.stoppedEarly.afterRound}: ${result.stoppedEarly.reason}` : ""}`,
    `- Тривалість: ${Math.floor(durationS / 60)} хв ${durationS % 60} с`,
    researchLine(result),
    ...(result.numberFixes ?? []).map((f) => `- Виправлено у звіті ${f.at.slice(0, 10)}: ${f.from} → ${f.to} (${oneLine(f.meaning || "число")}, за формулою ${f.formula})`),
    own.length ? `- Матеріали: ${own.map((m) => m.source).join(", ")}` : null,
    ...packs.map((p) => `- Проєкт: ${p.project.name}, ${p.entries.length} фрагментів, ${kb(p.bytes)}${p.assetBytes ? ` + зображення й PDF ${kb(p.assetBytes)}` : ""} (деталі в кінці звіту)`),
    "",
    "| Учасник | Роль | Модель | Транспорт | Ходів | Брав участь до кінця |",
    "|---|---|---|---|---|---|",
    seatRows,
    "",
    "---",
    "",
  ].filter((l) => l !== null);

  const body = result.report ?? fallbackBody(result);
  const appendix = [
    "",
    "---",
    "",
    "## Додаток: фінальні позиції учасників",
    "",
    ...lastPositions(result).map(({ label, roleTitle, text }) => `### Учасник ${label} (${roleTitle})\n\n${stripJsonBlock(text)}\n`),
  ];
  // Charts are drawn by the app; in the Markdown file their numbers also stand as tables.
  return withChartTables([...header, body, ...packs.flatMap(packSection), ...appendix, ...dossierAppendix(result)].join("\n"));
}

/** Who left and who joined in a "what if" branch. */
function lineupLine(result: ConsiliumResult, l?: BranchLineup): string | null {
  if (!l) return null;
  const name = (s: { label: string; provider: string; model?: string; usedModel?: string }, title: string) => `${title} (${s.label}, ${PROVIDER_NAMES[s.provider]}${modelNote(s)})`;
  const joined = result.seats.filter((s) => l.joined.includes(s.id)).map((s) => name(s, s.role.title));
  const parts = [l.left.length ? `вийшли ${l.left.map((s) => name(s, s.roleTitle)).join(", ")}` : "", joined.length ? `приєдналися ${joined.join(", ")}` : "", l.moderatorWas ? `модератором був ${PROVIDER_NAMES[l.moderatorWas.provider]}${modelNote(l.moderatorWas)}` : ""];
  return `- Новий склад гілки: ${parts.filter(Boolean).join("; ")}`;
}

/** Who ran Deep Research before round 1, and who got no dossier. */
function researchLine(result: ConsiliumResult): string | null {
  const ran = result.seats.filter((s) => s.deepResearch);
  if (!ran.length) return null;
  const done = new Set((result.dossiers ?? []).map((d) => d.seat));
  return `- Deep Research: ${ran.map((s) => `${s.label} (${PROVIDER_NAMES[s.provider]}${done.has(s.id) ? "" : ", без досьє"})`).join(", ")}`;
}

function dossierAppendix(result: ConsiliumResult): string[] {
  if (!result.dossiers?.length) return [];
  return [
    "",
    "---",
    "",
    "## Додаток: досьє Deep Research",
    "",
    ...result.dossiers.flatMap((d) => {
      const s = result.seats.find((x) => x.id === d.seat);
      return s ? [`### Учасник ${s.label} (${s.role.title})`, "", ...(d.file ? [`Файл: [${d.file}](${d.file})`, ""] : []), d.text, ""] : [];
    }),
  ];
}

function modelNote(x: { model?: string; usedModel?: string }): string {
  const model = x.usedModel ?? x.model;
  return model ? ` (${model})` : "";
}

function fallbackBody(result: ConsiliumResult): string {
  return `## Підсумку немає\n\nМодератор не зміг написати підсумок${result.reportError ? `: ${result.reportError}` : ""}. Нижче фінальні позиції учасників.`;
}

function lastPositions(result: ConsiliumResult) {
  const last = new Map<string, { label: string; roleTitle: string; text: string }>();
  for (const r of result.rounds) for (const [id, p] of Object.entries(r.positions)) last.set(id, p);
  return [...last.values()];
}

function oneLine(s: string, max = 90): string {
  const line = s.trim().split("\n")[0] ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** "Project context": what every participant knew about the project, so the report can be checked later. */
function packSection(p: ProjectPack): string[] {
  const snap = p.project.commit ? `${p.project.branch ?? "detached"} @ ${p.project.commit.slice(0, 12)}${p.project.dirty ? " + незакомічені зміни" : ""}` : "не git-репозиторій";
  return [
    "",
    "---",
    "",
    `## Контекст проєкту${p.dir ? `: ${p.project.name}` : ""}`,
    "",
    `Усі учасники отримали однаковий пакет і нічого більше з проєкту. Проєкт: ${p.project.name} (${p.project.root}), знімок: ${snap}. Відбір: ${p.selection === "librarian" ? "модератор як бібліотекар, перевірено людиною" : p.selection === "agent" ? "агент, який працює з проєктом і запустив консиліум (без перевірки людиною)" : "пошук за ключовими словами, перевірено людиною"}. Обсяг тексту: ${kb(p.bytes)} з ${p.budgetKb} KB${p.assetBytes ? `, зображення й PDF поза межею: ${kb(p.assetBytes)}` : ""}. SHA-256 пакета: \`${p.sha256}\`.`,
    "",
    "| Джерело | Розмір | Чому |",
    "|---|---|---|",
    ...p.entries.map((e) => `| ${e.path}${e.lines ? ` (рядки ${e.lines.from}-${e.lines.to})` : ""} | ${kb(e.bytes)} | ${(e.reason || "").replace(/\|/g, "/")} |`),
    ...(p.overBudget.length ? ["", `Не вмістилося в бюджет: ${p.overBudget.map((o) => o.path).join(", ")}.`] : []),
    ...(p.agentNotes.length ? ["", `Нотатки агентів (згенеровані, можуть бути застарілими): ${p.agentNotes.join(", ")}.`] : []),
  ];
}
