import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ConsiliumResult } from "../src/orchestrator/orchestrator.js";
import { numbersPrompt } from "../src/prompts/builder.js";
import { byAttention, calculate, checkFormula, type CheckedNumber, isNumberCode, mentions, ownPlaces, parseNumbers, placesOf, replaceNumber, reportPlaces, splitNumbers } from "../src/report/numbers.js";
import { checkNumbers, fixNumber, withoutFixes } from "../src/session/numbers.js";

const one = (f: string) => calculate(f)[0]?.lo;

describe("the moderator's list", () => {
  const list = '{"numbers":[{"text":"**182 400** $","meaning":"a year","formula":"3*4800*12+9600"}]}';
  const number = { text: "182 400 $", meaning: "a year", formula: "3*4800*12+9600" };

  it("comes off the end of the report", () => {
    expect(splitNumbers(`## Answer\nGo.\n\n\`\`\`json\n${list}\n\`\`\``)).toEqual({ report: "## Answer\nGo.", numbers: [number] });
    expect(splitNumbers(`## Answer\nGo.\n\n${list}`)).toEqual({ report: "## Answer\nGo.", numbers: [number] });
    expect(splitNumbers(`\`\`\`markdown\n## Answer\nGo.\n\`\`\`\n\`\`\`\n${list}\n\`\`\`\n`).report).toBe("```markdown\n## Answer\nGo.\n```");
    expect(splitNumbers('Go.\n```json\n{"numbers": []}\n```')).toEqual({ report: "Go.", numbers: [] });
  });

  it("never breaks the report when it is missing, cut off or wrong", () => {
    expect(splitNumbers("## Answer\nGo.")).toEqual({ report: "## Answer\nGo." });
    expect(splitNumbers('Go.\n\n```json\n{"numbers": [{"text": "1')).toEqual({ report: "Go." });
    expect(splitNumbers('Go.\n\n```json\n{"numbers": "none"}\n```')).toEqual({ report: "Go." });
    const chart = 'Go.\n\n```chart\n{"type":"bar"}\n```\n\n```json\n{"other": 1}\n```';
    expect(splitNumbers(chart)).toEqual({ report: chart });
    expect(splitNumbers('Go.\n```json\n{"numbers":[null, 5, {"text":"many"}, {"text": 12, "meaning": null}]}\n```').numbers).toEqual([{ text: "12", meaning: "" }]);
  });

  it("is read from an answer of its own, but not from the prompt's example", () => {
    expect(parseNumbers(`Here it is:\n\`\`\`json\n${list}\n\`\`\``)).toEqual([number]);
    expect(parseNumbers("There are no numbers.")).toBeNull();
    expect(numbersPrompt("Go.")).toContain("<report>\nGo.\n</report>");
  });
});

describe("the arithmetic", () => {
  it("knows signs, brackets, separators, percentages and ranges", () => {
    expect(one("3*4800*12+9600")).toBe(182400);
    expect(one("3 × 4 800 × 12 + 9 600 = 182 400")).toBe(182400);
    expect(one("(100 − 40) ÷ 8")).toBe(7.5);
    expect(one("-2 * (3 - 5)")).toBe(4);
    expect(one("200 + 10%")).toBeCloseTo(220);
    expect(one("20% * 30%")).toBeCloseTo(0.06);
    expect(one("1,5 млн * 2")).toBe(3e6);
    expect(calculate("3*10 .. 3*20")).toEqual([{ lo: 30, hi: 60 }]);
    expect(calculate("2 * 4,800")).toEqual([{ lo: 9600, hi: 9600 }, { lo: 9.6, hi: 9.6 }]);
  });

  it("refuses everything that is not arithmetic", () => {
    for (const f of ["", "9600", "9600 $", "1/0", "2**3", "alert(1)", "constructor", "3 people * 5", "10–20", "(1+2", "1+", "2026-12-28 + x", "9".repeat(300)]) expect(calculate(f), f).toEqual([]);
  });

  it("compares the result with the number as written", () => {
    const ok = (text: string, f: string) => checkFormula(text, f)?.ok;
    expect(ok("182 400 $", "3*4800*12+9600")).toBe(true);
    expect(ok("$182,400", "3*4800*12+9600")).toBe(true);
    expect(ok("15%", "30/200")).toBe(true);
    expect(ok("15%", "30/200*100")).toBe(true);
    expect(ok("1,8 млн грн", "600000*3")).toBe(true);
    expect(ok("1,8 млн грн", "0.6*3")).toBe(true);
    expect(ok("33,3%", "1/3")).toBe(true);
    expect(ok("30–60", "3*10 .. 3*20")).toBe(true);
    expect(ok("30–60", "3*15")).toBe(true);
    expect(ok("≈ 180 тис.", "3*4800*12+9600")).toBe(true);
    expect(ok("182 400 $", "3*4800*12+19600")).toBe(false);
    expect(ok("16%", "30/200")).toBe(false);
    expect(ok("30–60", "3*10 .. 3*25")).toBe(false);
    expect(checkFormula("45", "3*10 .. 3*20")).toBeNull();
    expect(checkFormula("12 of 30", "4*3")).toBeNull();
  });

  it("writes the result the way the report writes the number", () => {
    const fixed = (text: string, f: string) => checkFormula(text, f)?.result;
    expect(fixed("172 400 $", "3*4800*12+9600")).toBe("182 400 $");
    expect(fixed("$172,400", "3*4800*12+9600")).toBe("$182,400");
    expect(fixed("1,5 млн грн", "600000*3")).toBe("1,8 млн грн");
    expect(fixed("16%", "30/200")).toBe("15%");
    expect(fixed("30–50%", "3*10 .. 3*20")).toBe("30–60%");
    expect(fixed("2 роки", "7/2")).toBe("3,5 роки");
  });
});

describe("a number in a text", () => {
  it("is found in another notation, and a short one proves nothing", () => {
    expect(mentions("Total: 182,400 USD", "182 400 $")).toBe("yes");
    expect(mentions("Дохід 1,8 млн", "1 800 000 грн")).toBe("yes");
    expect(mentions("швидший на 30-40%", "30–40%")).toBe("yes");
    expect(mentions("у 30 компаніях", "30%")).toBe("no");
    expect(mentions("| missed, % | 7.2 / 9.1 / 14.8 |", "7.2–14.8 %")).toBe("unsure");
    expect(mentions("| missed, % | 7.2 / 9.1 |", "7.2–14.8 %")).toBe("no");
    expect(mentions("Section 3 of 12", "12 місяців")).toBe("unsure");
    expect(mentions("Total: 1182,400", "182 400 $")).toBe("no");
  });

  it("is not a part of a longer number, a date or a version", () => {
    const at = (s: string, n: string) => placesOf(s, n).length;
    expect(at("12, v1.12, 12.5, 2026-12-28, 112, 12%, 12 000 and 12.", "12")).toBe(2);
    expect(at("**182 400** $ і 182\u00a0400 $", "182 400 $")).toBe(2);
    expect(at("30–40% and 40%", "40%")).toBe(1);
  });

  it("keeps its place among equal numbers", () => {
    const list = [{ text: "12", meaning: "a" }, { text: "5", meaning: "b" }, { text: "12", meaning: "c" }];
    expect(ownPlaces(["x", "y", "z"], list, 0)).toEqual(["x"]);
    expect(ownPlaces(["x", "y", "z"], list, 2)).toEqual(["y"]);
    expect(ownPlaces(["x", "y"], list, 1)).toEqual(["x", "y"]);
  });
});

const REPORT = "## Коротка відповідь\nРазом **172 400** $ на рік.\n\n## Розбіжності\n| Стаття | Сума |\n|---|---|\n| Команда | 172 400 $ |\n\n```chart\n{\"x\":\"172 400 $\"}\n```\n\n[звіт](https://x.test/172 400 $)";

describe("the fix", () => {
  it("lists every place outside charts and links, with its section", () => {
    expect(reportPlaces(REPORT, "172 400 $").map((p) => p.section)).toEqual(["Коротка відповідь", "Розбіжності"]);
  });

  it("changes only the chosen places", () => {
    expect(replaceNumber(REPORT, "172 400 $", "182 400 $", [1])).toBe(REPORT.replace("| 172 400 $ |", "| 182 400 $ |"));
    expect(replaceNumber(REPORT, "172 400 $", "182 400 $", [0])).toBe(REPORT.replace("**172 400** $", "**182 400 $**"));
    expect(replaceNumber(REPORT, "172 400 $", "182 400 $", [5])).toBeNull();
  });
});

describe("numbers in inline code", () => {
  const md = "Проба коштує `30–50` год, тобто `7,5 × 1,2 − 7,5 = 1,5` дня. Ключ `retry_30` і `max(30, 50)` не числа.";
  it("finds a number the moderator put in code, and nothing in real code", () => {
    expect(reportPlaces(md, "30–50 год")).toHaveLength(1);
    expect(reportPlaces(md, "1,5 дня")).toHaveLength(1);
    expect(reportPlaces(md, "30")).toHaveLength(0);
    expect(["30–50", "+0–90", "24 h", "40 год."].every(isNumberCode)).toBe(true);
    expect(["retry_30", "max(30, 50)", "GalleryView.kt:81", "{3}", "x86", "абв"].some(isNumberCode)).toBe(false);
  });
  it("replaces it with its code marks balanced", () => {
    expect(replaceNumber(md, "30–50 год", "30–60 год", [0])).toContain("коштує `30–60 год`, тобто");
  });
});

const position = (sources: string[]) => ({ thesis: "t", arguments: [], sources, confidence: 0.5, open_questions: [], agree_with: [], disagree_with: [] });
const result = (numbers: ConsiliumResult["numbers"]): ConsiliumResult => ({
  seats: [{ id: "eco", label: "A", provider: "claude", transport: "acp", role: { id: "economist", title: "Економіст", summary: "", instructions: "" } }] as unknown as ConsiliumResult["seats"],
  moderator: { provider: "claude", usedFallback: false },
  rounds: [{ round: 0, positions: { eco: { label: "A", roleTitle: "Економіст", text: "Найм дешевший на 35%, див. https://djinni.co/salaries", position: position(["https://djinni.co/salaries/", "Stack Overflow Survey 2026"]) } } }] as unknown as ConsiliumResult["rounds"],
  turns: [],
  dropped: [],
  stoppedEarly: null,
  userNotes: [],
  report: REPORT,
  numbers,
  startedAt: "2026-12-28T00:00:00.000Z",
  finishedAt: "2026-12-28T00:01:00.000Z",
});

describe("the sources", () => {
  it("says only what was checked", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "numbers-"));
    await mkdir(path.join(dir, "materials/project"), { recursive: true });
    await writeFile(path.join(dir, "materials/project/budget.md"), "Ліцензії коштують 9 600 $ на рік.");
    await writeFile(path.join(dir, "materials/scan.pdf"), "%PDF");
    await writeFile(path.join(dir, "secret.md"), "777 000");
    const material = (p: string) => ({ path: p, source: p, kind: "file" as const, bytes: 1 });
    const of = async (text: string, source?: string, formula?: string) => {
      const [n] = await checkNumbers(dir, [material("materials/project/budget.md"), material("materials/scan.pdf")], result([{ text, meaning: "", ...(source ? { source } : {}), ...(formula ? { formula } : {}) }]), "Оренда коштує 3 400 грн на місяць, це 20–30 год роботи. Строк 12 місяців.");
      return `${n!.state} ${n!.reason}`;
    };
    expect(await of("9 600 $", "budget.md")).toBe("ok in_file");
    expect(await of("9 700 $", "project/budget.md")).toBe("none not_in_file");
    expect(await of("9 600 $", "scan.pdf")).toBe("named file_unread");
    expect(await of("35%", "https://www.djinni.co/salaries")).toBe("named link_unopened");
    expect(await of("35%", "https://invented.example/x")).toBe("none unknown_source");
    expect(await of("35%", "Stack Overflow Survey 2026")).toBe("named cited");
    expect(await of("35%", "A")).toBe("none estimate");
    expect(await of("36%", "Participant A")).toBe("none not_in_answer");
    expect(await of("35%", "moderator")).toBe("none moderator");
    expect(await of("777 000", "../secret.md")).toBe("none unknown_source");
    expect(await of("35%")).toBe("none no_source");
    expect(await of("3 400 грн", "question")).toBe("ok in_question");
    expect(await of("3 400 грн", "Питання")).toBe("ok in_question");
    expect(await of("12 місяців", "the user's question")).toBe("named maybe_question");
    expect(await of("3 500 грн", "question")).toBe("none not_in_question");
    expect(await of("20–30 год")).toBe("named maybe_question");
    expect(await of("12 місяців")).toBe("none no_source");
    expect(await of("3 400 грн", "moderator")).toBe("none moderator");
    expect(await of("3 400 грн", "budget.md")).toBe("none not_in_file");
    expect(await of("182 400 $", "moderator", "3*4800*12+9600")).toBe("ok adds_up");
    expect(await of("172 400 $", "budget.md", "3*4800*12+9600")).toBe("mismatch differs");
    expect(await of("9 600 $", "budget.md", "licences")).toBe("ok in_file");
  });

  it("replaces a wrong number and brings the first report back", () => {
    const r = result([{ text: "172 400 $", meaning: "a year", formula: "3*4800*12+9600" }]);
    const seen = { text: "172 400 $", to: "182 400 $" };
    const fixed = fixNumber(r, 0, [0, 1], seen, "2026-12-28T10:00:00.000Z")!;
    expect(reportPlaces(fixed.report!, "182 400 $")).toHaveLength(2);
    expect(fixed.report).toContain('{"x":"172 400 $"}');
    expect(fixed.numbers![0]!.text).toBe("182 400 $");
    expect(fixed.numberFixes).toMatchObject([{ from: "172 400 $", to: "182 400 $", places: 2 }]);
    expect(fixNumber(fixed, 0, [0], seen, "")).toBeNull();
    expect(fixNumber(r, 0, [0], { ...seen, to: "1 $" }, "")).toBeNull();
    expect(withoutFixes(fixed)).toEqual(r);
  });

  it("puts what needs attention first", () => {
    const list = (["ok", "named", "none", "mismatch", "ok"] as const).map((state) => ({ state }) as CheckedNumber);
    expect(byAttention(list)).toEqual([3, 2, 1, 0, 4]);
  });
});
