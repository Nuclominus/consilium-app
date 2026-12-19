import { describe, expect, it } from "vitest";
import { extractJson, parseModeratorCheck, parsePosition, parseTitle, stripJsonBlock } from "../src/prompts/position.js";

describe("position parsing", () => {
  it("takes the last fenced json block", () => {
    const text = 'a\n```json\n{"thesis":"old"}\n```\nb\n```json\n{"thesis":"new","confidence":0.9}\n```';
    expect(parsePosition(text)).toMatchObject({ thesis: "new", confidence: 0.9, arguments: [] });
  });
  it("falls back to a bare object", () => {
    expect(extractJson('text {"continue": false, "reason": "x"} tail')).toEqual({ continue: false, reason: "x" });
  });
  it("rejects invalid shapes", () => {
    expect(parsePosition('```json\n{"confidence": 3}\n```')).toBeNull();
    expect(parseModeratorCheck("no json")).toBeNull();
  });
  it("strips the trailing json block", () => {
    expect(stripJsonBlock('Answer.\n\n```json\n{"thesis":"x"}\n```\n')).toBe("Answer.");
  });
  it("keeps chart and table text that comes before the json block", () => {
    const text = 'Intro.\n\n```chart\n{"type":"bar"}\n```\n\n### Next\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```json\n{"thesis":"x","summary":"s"}\n```';
    expect(stripJsonBlock(text)).toBe('Intro.\n\n```chart\n{"type":"bar"}\n```\n\n### Next\n| a | b |\n|---|---|\n| 1 | 2 |');
    expect(extractJson(text)).toEqual({ thesis: "x", summary: "s" });
  });
  it("leaves the text alone when it ends with a non-json block", () => {
    expect(stripJsonBlock('Text.\n\n```chart\n{"type":"bar"}\n```')).toBe('Text.\n\n```chart\n{"type":"bar"}\n```');
  });
});

describe("chat title parsing", () => {
  it("reads the title from the JSON block and cleans it", () => {
    expect(parseTitle('```json\n{"title": "«Міграція на Kotlin 2.1».  "}\n```')).toBe("Міграція на Kotlin 2.1");
  });
  it("accepts a bare one-line title", () => {
    expect(parseTitle("Назва: Вибір CI для монорепо")).toBe("Вибір CI для монорепо");
  });
  it("rejects prose and empty titles", () => {
    expect(parseTitle("I think the title could be\nsomething like this")).toBeNull();
    expect(parseTitle('```json\n{"title": "  "}\n```')).toBeNull();
  });
  it("cuts an overlong title at a word", () => {
    const t = parseTitle(`{"title": "${"слово ".repeat(30)}"}`)!;
    expect(t.length).toBeLessThanOrEqual(61);
    expect(t.endsWith("…")).toBe(true);
  });
});
