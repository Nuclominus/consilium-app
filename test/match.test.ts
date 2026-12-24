import { describe, expect, it } from "vitest";
import { matcher } from "../src/session/match.js";

const found = (query: string, text: string) => matcher(query)!.ranges(text).map(([a, b]) => text.slice(a, b));

describe("text matcher", () => {
  it("ignores case and needs at least two characters", () => {
    expect(found("РИНОК", "Ринок росте, а ринок праці ні")).toEqual(["Ринок", "ринок"]);
    expect(matcher(" a ")).toBeNull();
    expect(matcher("  ")).toBeNull();
  });

  it("finds a Ukrainian word in its other forms", () => {
    expect(found("продуктивність", "Продуктивність не падає, а про продуктивності команди мало даних")).toEqual(["Продуктивність", "продуктивності"]);
    expect(found("підписка", "Ціна підписки й двох підписок")).toEqual(["підписки", "підписок"]);
  });

  it("does not take a different word for another form", () => {
    expect(found("інтерес", "швидкий інтернет")).toEqual([]);
    expect(found("модель", "модний одяг")).toEqual([]);
    expect(found("model", "modern modes")).toEqual([]);
  });

  it("treats the three apostrophes and ґ as one letter", () => {
    expect(found("здоров'я", "Здоров’я і здоровʼя")).toEqual(["Здоров’я", "здоровʼя"]);
    expect(found("грунт", "ґрунт")).toEqual(["ґрунт"]);
  });

  it("needs every word of the query and marks each of them", () => {
    const m = matcher("тиждень пілот")!;
    expect(m.matches("Чотириденний тиждень без проби")).toBe(false);
    expect(m.matches("Пілот на один тиждень")).toBe(true);
    expect(found("тиждень пілот", "Пілот на один тиждень")).toEqual(["Пілот", "тиждень"]);
  });

  it("finds parts of words, numbers and addresses as written", () => {
    expect(found("4,5:1", "контраст 4,5:1")).toEqual(["4,5:1"]);
    expect(found("example.com/a", "https://example.com/a?b")).toEqual(["example.com/a"]);
    expect(found("(a+b", "x (a+b) y")).toEqual(["(a+b"]);
  });
});
