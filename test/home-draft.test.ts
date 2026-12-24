import { describe, expect, it } from "vitest";
import { clearDraft, newDraft, startWithPanel } from "../web/src/draft.js";
import { DEFAULT_PANEL, lineupChanged, lineupOf, panelGroups } from "../web/src/lineup.js";
import type { MetaPanel, Space } from "../web/src/types.js";

const panel = (id: string, more: Partial<MetaPanel> = {}): MetaPanel =>
  ({
    id,
    name: id,
    source: "builtin",
    spaces: [],
    moderator: { provider: "claude" },
    participants: [
      { id: "analyst", provider: "claude", role: "analyst", model: "opus" },
      { id: "skeptic", provider: "gpt", role: "skeptic" },
    ],
    ...more,
  }) as MetaPanel;

describe("the list of panels in the participants menu", () => {
  const space = { id: "app" } as Space;
  const panels = [panel("expert"), panel("mine", { source: "user" }), panel("debate"), panel("for-app", { source: "user", spaces: ["app"] })];
  const ids = (list: MetaPanel[], s: Space | null) => panelGroups(list, s).map((g) => [g.own, g.panels.map((p) => p.id)]);

  it("puts the person's own panels before the built-in ones", () => {
    expect(ids(panels, null)).toEqual([[true, ["mine", "for-app"]], [false, ["expert", "debate"]]]);
  });

  it("starts with the panel offered in the open space", () => {
    expect(ids(panels, space)).toEqual([[true, ["for-app", "mine"]], [false, ["expert", "debate"]]]);
  });

  it("leaves out a group with nothing in it", () => {
    expect(ids([panel("expert")], null)).toEqual([[false, ["expert"]]]);
  });
});

describe("whether the line-up differs from its panel", () => {
  const p = panel("expert");
  const own = { seats: lineupOf(p), moderator: null, models: {} };

  it("is unchanged as the panel gives it, and again after a model is set back", () => {
    expect(lineupChanged(p, own)).toBe(false);
    expect(lineupChanged(p, { ...own, seats: own.seats.map((s) => ({ ...s })) })).toBe(false);
  });

  it("notices another model, role, seat count and order", () => {
    const [a, b] = own.seats as [(typeof own.seats)[0], (typeof own.seats)[0]];
    for (const seats of [[{ ...a, model: "sonnet" }, b], [a, { ...b, role: "engineer" }], [a], [b, a]]) expect(lineupChanged(p, { ...own, seats })).toBe(true);
  });

  it("notices a moderator changed by its model or in the form", () => {
    expect(lineupChanged(p, { ...own, models: { "@moderator": "opus" } })).toBe(true);
    expect(lineupChanged(p, { ...own, moderator: { provider: "gpt" } })).toBe(true);
  });
});

describe("the draft of a question", () => {
  const typed = () => Object.assign(newDraft(), { question: "Why?", tagged: ["app"], panelId: "debate", lineup: lineupOf(panel("debate")), models: { "@moderator": "opus" }, rounds: 3 });

  it("is empty after the question is sent, so it does not come back", () => {
    const d = typed();
    clearDraft(d);
    expect(d).toEqual(newDraft());
    expect(d).toMatchObject({ question: "", lineup: null, panelId: DEFAULT_PANEL });
  });

  it("keeps the question when another panel is chosen on the panels page, but takes that panel's line-up", () => {
    const d = typed();
    startWithPanel(d, "mine");
    expect(d).toMatchObject({ question: "Why?", tagged: ["app"], panelId: "mine", lineup: null, models: {}, rounds: null });
  });
});
