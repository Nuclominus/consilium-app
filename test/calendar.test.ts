import { describe, expect, it } from "vitest";
import { addDays, allowed, clampDay, dayForKey, formatDay, hasMonth, monthTitle, monthWeeks, parseDay, placeCalendar, toggled, weekdayNames, yearsFor } from "../web/src/calendar.js";

const UK = "uk-UA";
const EN = "en-US";

describe("opening", () => {
  it("opens on the first click and closes on the second, on the field and on the icon", () => {
    for (const by of ["field", "button"] as const) {
      expect(toggled(null, by)).toBe(by);
      expect(toggled(by, by)).toBeNull();
    }
    expect(toggled("field", "button")).toBeNull();
  });
});

describe("the month", () => {
  it("starts weeks on Monday and keeps six rows", () => {
    const feb = monthWeeks("2027-02-10");
    expect(feb).toHaveLength(6);
    expect(feb[0]).toEqual(["2027-02-01", "2027-02-02", "2027-02-03", "2027-02-04", "2027-02-05", "2027-02-06", "2027-02-07"]);
    expect(feb.flat().filter(Boolean)).toHaveLength(28);
    // 1 August 2027 is a Sunday, so the month needs all six rows.
    const aug = monthWeeks("2027-08-31");
    expect(aug[0]).toEqual([null, null, null, null, null, null, "2027-08-01"]);
    expect(aug[5]!.slice(0, 2)).toEqual(["2027-08-30", "2027-08-31"]);
  });

  it("has every day once in months where the clocks change and in a leap year", () => {
    for (const [month, days] of [["2027-03-01", 31], ["2027-10-01", 31], ["2028-02-01", 29]] as const) {
      const all = monthWeeks(month).flat().filter(Boolean);
      expect(new Set(all).size).toBe(days);
      expect(all).toHaveLength(days);
    }
  });

  it("steps over the ends of months and years", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
  });
});

describe("limits", () => {
  const limits = { min: "2026-12-24", max: "2027-02-10" };
  it("allows the ends themselves", () => {
    expect(["2026-12-23", "2026-12-24", "2027-02-10", "2027-02-11"].map((d) => allowed(d, limits))).toEqual([false, true, true, false]);
    expect(clampDay("2030-01-01", limits)).toBe("2027-02-10");
    expect(allowed("1990-01-01", {})).toBe(true);
  });
  it("stops the arrows at the months that have a day to pick", () => {
    expect(hasMonth("2026-12-31", -1, limits)).toBe(false);
    expect(hasMonth("2026-12-31", 1, limits)).toBe(true);
    expect(hasMonth("2027-02-01", 1, limits)).toBe(false);
  });
  it("offers only the years within them, and a range around today without them", () => {
    expect(yearsFor("2026-12-24", "2026-12-24", limits)).toEqual([2026, 2027]);
    const open = yearsFor("2026-12-24", "2026-12-24", {});
    expect([open[0], open.at(-1)]).toEqual([2006, 2046]);
  });
});

describe("keyboard", () => {
  const go = (day: string, key: string, shift = false, limits = {}) => dayForKey(day, key, shift, limits);
  it("moves by days, weeks, months and years", () => {
    expect(go("2026-12-31", "ArrowRight")).toBe("2027-01-01");
    expect(go("2027-01-01", "ArrowLeft")).toBe("2026-12-31");
    expect(go("2026-12-24", "ArrowUp")).toBe("2026-12-17");
    expect(go("2026-12-24", "ArrowDown")).toBe("2026-12-31");
    expect(go("2026-12-24", "Home")).toBe("2026-12-21");
    expect(go("2026-12-24", "End")).toBe("2026-12-27");
    expect(go("2026-12-24", "PageDown", true)).toBe("2027-12-24");
  });
  it("stops at the last day of a shorter month", () => {
    expect(go("2027-01-31", "PageDown")).toBe("2027-02-28");
    expect(go("2027-03-31", "PageUp")).toBe("2027-02-28");
    expect(go("2028-02-29", "PageUp", true)).toBe("2027-02-28");
  });
  it("stays within the limits and leaves other keys alone", () => {
    expect(go("2026-12-24", "ArrowUp", false, { min: "2026-12-20" })).toBe("2026-12-20");
    expect(go("2026-12-24", "PageDown", false, { max: "2026-12-24" })).toBe("2026-12-24");
    expect(go("2026-12-24", "Enter")).toBeNull();
  });
});

describe("place", () => {
  const size = { w: 312, h: 354 };
  const field = (left: number, top: number) => ({ left, right: left + 250, top, bottom: top + 38 });
  it("goes under the field, or over it near the bottom", () => {
    expect(placeCalendar(field(400, 300), size, { w: 1380, h: 900 })).toEqual({ left: 400, top: 342 });
    expect(placeCalendar(field(400, 700), size, { w: 1380, h: 900 })).toEqual({ left: 400, top: 342 });
  });
  it("goes beside the field in a low window, on the side with room", () => {
    expect(placeCalendar(field(193, 292), size, { w: 900, h: 600 })).toEqual({ left: 447, top: 238 });
    expect(placeCalendar(field(457, 292), size, { w: 900, h: 600 })).toEqual({ left: 141, top: 238 });
  });
  it("never leaves the window", () => {
    expect(placeCalendar(field(1200, 100), size, { w: 1380, h: 900 }).left).toBe(1060);
    expect(placeCalendar(field(10, 100), size, { w: 330, h: 300 })).toEqual({ left: 8, top: 8 });
  });
});

describe("language", () => {
  it("names months and weekdays in both languages", () => {
    expect([monthTitle("2027-01-24", UK), monthTitle("2027-01-24", EN)]).toEqual(["Січень 2027", "January 2027"]);
    expect(weekdayNames(UK).map((d) => d.long)).toEqual(["понеділок", "вівторок", "середа", "четвер", "пʼятниця", "субота", "неділя"]);
    expect(weekdayNames(EN).map((d) => d.short)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
  });
  it("writes and reads a date in the language's order", () => {
    expect([formatDay("2027-01-24", UK), formatDay("2027-01-24", EN)]).toEqual(["24.01.2027", "01/24/2027"]);
    expect([parseDay("24.1.2027", UK), parseDay(" 1/24/2027 ", EN), parseDay("2027-01-24", UK)]).toEqual(["2027-01-24", "2027-01-24", "2027-01-24"]);
  });
  it("does not take an unfinished or impossible date", () => {
    for (const s of ["", "24.01", "24.01.20", "31.02.2027", "24.13.2027", "tomorrow"]) expect(parseDay(s, UK)).toBeNull();
  });
});
