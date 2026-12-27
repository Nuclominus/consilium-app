import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_DIR, listPresets, loadRole, saveUserRole } from "../src/config/load.js";
import { freeColor, SEAT_COLOR_COUNT, seatColors } from "../src/session/seat-colors.js";
import { ICON_WORDS, TITLE_WORDS } from "../web/src/i18n/iconWords.js";
import { withoutSeat, withSeat } from "../web/src/lineup.js";
import { findIcons, MODERATOR_ICON, ROLE_ICONS, roleIcon } from "../web/src/roleIcons.js";
import { dressSeats } from "../web/src/seats.js";
import type { Seat } from "../web/src/types.js";

const seat = (id: string, title: string, more: Partial<Seat> = {}): Seat => ({ id, label: "A", provider: "claude", role: { id, title }, transport: "acp", ...more });

describe("seat colours", () => {
  it("gives each seat the first free colour and keeps the ones already set", () => {
    expect(seatColors([{}, {}, {}])).toEqual([0, 1, 2]);
    expect(seatColors([{}, { color: 0 }, {}])).toEqual([1, 0, 2]);
    expect(seatColors([{ color: 99 }, { color: -1 }])).toEqual([0, 1]);
  });

  it("repeats colours evenly when more people sit at the table than there are colours", () => {
    const colors = seatColors(Array.from({ length: 10 }, () => ({})));
    expect(new Set(colors.slice(0, SEAT_COLOR_COUNT)).size).toBe(SEAT_COLOR_COUNT);
    expect(colors.slice(SEAT_COLOR_COUNT)).toEqual([0, 1]);
    expect(freeColor([0, 1, 3])).toBe(2);
  });

  it("does not recolour the others when someone leaves, and gives a newcomer the freed colour", () => {
    const left = withoutSeat([{ id: "a" }, { id: "b" }, { id: "c" }] as { id: string; color?: number }[], 0);
    expect(seatColors(left)).toEqual([1, 2]);
    const joined = withSeat(left, { id: "d" });
    expect(seatColors(joined)).toEqual([1, 2, 0]);
  });

  it("writes no colours down while the order alone gives them", () => {
    const left = withoutSeat([{ id: "a" }, { id: "b" }, { id: "c" }] as { id: string; color?: number }[], 2);
    expect(left).toEqual([{ id: "a" }, { id: "b" }]);
    expect(withSeat(left, { id: "c" })).toEqual([{ id: "a" }, { id: "b" }, { id: "c" }]);
  });
});

describe("a role that sits at the table twice", () => {
  it("gets a number and a colour of its own", () => {
    const seats = dressSeats([seat("analyst", "Analyst"), seat("skeptic", "Skeptic"), seat("analyst-2", "Analyst")]);
    expect(seats.map((s) => s.number)).toEqual([1, undefined, 2]);
    expect(new Set(seats.map((s) => s.color)).size).toBe(3);
  });

  it("is not numbered when the side already tells the two apart", () => {
    const seats = dressSeats([seat("pro", "Speaker", { stance: "pro" }), seat("con", "Speaker", { stance: "con" })]);
    expect(seats.map((s) => s.number)).toEqual([undefined, undefined]);
  });
});

describe("role icons", () => {
  it("every shipped role has one that exists, and no two share it", async () => {
    const icons = await Promise.all((await listPresets("roles", { builtin: BUILTIN_DIR, user: "/none" })).map(async (id) => (await loadRole(id)).icon));
    for (const i of icons) expect(ROLE_ICONS).toHaveProperty(i!);
    expect(new Set(icons).size).toBe(icons.length);
    expect(icons).not.toContain(MODERATOR_ICON);
  });

  it("an old role without an icon gets one by its id, then by its name, then a person", () => {
    expect(roleIcon({ id: "skeptic", title: "Anything" })).toBe("message-circle-question");
    expect(roleIcon({ id: "x", title: "Юрист з договорів" })).toBe("scale");
    expect(roleIcon({ id: "x", title: "Financial advisor" })).toBe("coins");
    expect(roleIcon({ id: "x", title: "Керівник управління" })).toBe("briefcase-business");
    expect(roleIcon({ id: "x", title: "Бабуся" })).toBe("user");
    expect(roleIcon({ id: "constructor", title: "", icon: "no-such-icon" })).toBe("user");
    expect(roleIcon({ id: "skeptic", icon: "leaf" })).toBe("leaf");
  });

  it("is found by words in both languages", () => {
    expect(findIcons("гроші")).toContain("coins");
    expect(findIcons(" LAW ")).toContain("scale");
    expect(findIcons("")).toHaveLength(Object.keys(ROLE_ICONS).length);
    expect(findIcons("zzz")).toEqual([]);
    for (const [icon] of TITLE_WORDS) expect(ICON_WORDS).toHaveProperty(icon);
  });

  it("is saved with the person's role", async () => {
    const dirs = { builtin: BUILTIN_DIR, user: await mkdtemp(path.join(os.tmpdir(), "consilium-icons-")) };
    await saveUserRole({ id: "lawyer", title: "Lawyer", prompt: "You are a lawyer.", icon: "scale" }, dirs);
    expect((await loadRole("lawyer", dirs)).icon).toBe("scale");
    expect(await readFile(path.join(dirs.user, "roles", "lawyer.yaml"), "utf8")).toContain("icon: scale");
    await expect(saveUserRole({ id: "lawyer", title: "L", prompt: "p", icon: "../x" }, dirs)).rejects.toThrow();
  });
});
