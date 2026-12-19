import { describe, expect, it } from "vitest";
import { DETAILED_REPORT_RULES, synthesisPrompt } from "../src/prompts/builder.js";
import { normalizeReport, REPORT_FORMAT_RULES } from "../src/report/format.js";

const canonical = ["## Коротка відповідь", "Текст.", "", "## Позиції учасників", "**Аналітик (A).** Позиція."].join("\n");

describe("normalizeReport", () => {
  it("keeps a report that already follows the layout", () => {
    expect(normalizeReport(canonical)).toBe(canonical);
  });

  it("drops a title heading and the numbering of sections (the headless report case)", () => {
    const md = [
      "# Прискорення холодного старту Android: підсумок консиліуму",
      "",
      "## 1. Коротка відповідь",
      "Текст.",
      "",
      "## 2. Позиції учасників",
      "**Аналітик (A).** Позиція.",
    ].join("\n");
    expect(normalizeReport(md)).toBe(canonical);
  });

  it("brings H1 or H3 sections to level 2 and keeps sub-sections below them", () => {
    expect(normalizeReport("# Short answer\nx\n\n## Detail\ny\n\n# Sources\n- a")).toBe("## Short answer\nx\n\n### Detail\ny\n\n## Sources\n- a");
    expect(normalizeReport("### 1) Short answer\nx\n\n### 2) Sources\n- a")).toBe("## Short answer\nx\n\n## Sources\n- a");
  });

  it("unwraps a markdown fence and strips bold from headings", () => {
    expect(normalizeReport("```markdown\n## **1. Коротка відповідь**\nТекст.\n\n## Позиції учасників\n**Аналітик (A).** Позиція.\n```")).toBe(canonical);
  });

  it("turns numbered bold lines into headings only when there are no headings", () => {
    expect(normalizeReport("**1. Коротка відповідь**\nТекст.\n\n**2. Позиції учасників**\n**Аналітик (A).** Позиція.")).toBe(canonical);
    expect(normalizeReport("**Важливо**\nТекст.")).toBe("**Важливо**\nТекст.");
  });

  it("leaves headings inside code blocks and a lone section with sub-sections alone", () => {
    const code = "## Коротка відповідь\n```\n# not a heading\n```\n\n## Джерела\n- a";
    expect(normalizeReport(code)).toBe(code);
    const lone = "## Коротка відповідь\nx\n\n### Деталі\ny";
    expect(normalizeReport(lone)).toBe(lone);
  });

  it("removes a rule under a dropped title", () => {
    expect(normalizeReport("# Звіт\n\n---\n\n## Коротка відповідь\nx\n\n## Джерела\n- a")).toBe("## Коротка відповідь\nx\n\n## Джерела\n- a");
  });
});

describe("synthesis prompt", () => {
  it("asks for the same layout with the default sections and with a scenario's own sections", () => {
    const base = { question: "Q", rounds: [], dropped: [], language: "auto", userNotes: [] };
    expect(synthesisPrompt(base)).toContain(REPORT_FORMAT_RULES);
    expect(synthesisPrompt({ ...base, scenario: { id: "x", title: "X", stances: {}, synthesis: "Sections: 1. Verdict." } as never })).toContain(REPORT_FORMAT_RULES);
  });

  it("asks for a detailed report only after Deep Research", () => {
    const base = { question: "Q", rounds: [], dropped: [], language: "auto", userNotes: [] };
    expect(synthesisPrompt(base)).not.toContain(DETAILED_REPORT_RULES);
    const withDossier = synthesisPrompt({ ...base, dossiers: [{ label: "A", roleTitle: "Analyst", text: "Findings." }] });
    expect(withDossier).toContain(DETAILED_REPORT_RULES);
    expect(withDossier).toContain(REPORT_FORMAT_RULES);
  });
});
