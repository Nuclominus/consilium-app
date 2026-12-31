import { useRef } from "preact/hooks";
import { t } from "../i18n";
import { pt } from "../i18n/presets";
import { providerLine, seatTitle } from "../model";
import { numbered } from "../seats";
import { seatColors } from "../../../src/session/seat-colors.js";
import { type LineupSeat, panelGroups, withoutSeat, withSeat } from "../lineup";
import { missingAgents, useDisconnected } from "../panels";
import type { Meta, MetaPanel, Moderator, Space } from "../types";
import { Dropdown } from "./Dropdown";
import { ModelSelect } from "./ModelSelect";
import { MissingAgents } from "./PanelForm";
import { MAX_SEATS, newSeat, RoleSelect, SeatModelSelect, uniqueId } from "./PanelEditor";
import { Icon } from "./icons";
import { SeatAvatar } from "./SeatAvatar";

export function PanelMenu({
  meta,
  panel,
  moderator,
  scenario,
  seats,
  branch,
  changed,
  models,
  onPick,
  onReset,
  onSeats,
  onModel,
  onEditRoles,
  space,
  onSave,
  hot,
  onHot,
}: {
  meta: Meta;
  /** The panel the line-up comes from; a branch has none, only a list to take one from. */
  panel: MetaPanel | null;
  moderator: Moderator;
  scenario: string;
  seats: LineupSeat[];
  /** The line-up of a "what if" branch: opens upwards and says what happens to each seat. */
  branch?: {
    /** By seat: true when it goes on with its answers. */
    keeps: boolean[];
    /** Why the branch cannot start with this line-up. */
    problem?: string;
  };
  /** The line-up or the moderator is not as the panel (or the chat, for a branch) says. */
  changed: boolean;
  models: Record<string, string>;
  onPick: (id: string) => void;
  /** Back to the panel's own line-up. */
  onReset: () => void;
  onSeats: (s: LineupSeat[]) => void;
  onModel: (key: string, v: string) => void;
  onEditRoles?: () => void;
  /** Its own panels come first. */
  space: Space | null;
  /** Save the line-up as a panel. */
  onSave?: () => void;
  /** The seat under the pointer here or at the table. */
  hot?: number | null;
  onHot?: (i: number | null) => void;
}) {
  const off = useDisconnected();
  const stanceTitles = meta.scenarios.find((s) => s.id === scenario)?.stances ?? {};
  const roleOf = (id: string) => meta.roles.find((r) => r.id === id);
  const colors = seatColors(seats);
  const numbers = numbered(seats, (s) => `${s.role}|${s.stance ?? ""}`);
  const picker = useRef<HTMLDivElement>(null);
  const edit = (i: number, change: Partial<LineupSeat>) => {
    const next = seats.map((s, j) => (j === i ? { ...s, ...change } : s));
    if (change.role) next[i] = { ...next[i]!, id: next[i]!.stance ? next[i]!.id : uniqueId(change.role, next, next[i]!.id) };
    onSeats(next);
  };
  return (
    <div class={`menu${branch ? " up lineup-menu" : ""}`} style={branch ? undefined : "top:calc(100% + 6px);left:44px;width:min(500px, calc(100% - 44px))"} role="dialog" aria-label={branch ? t("Line-up of the branch") : t("Participants")}>
      <div class="panel-head">
        <div class="menu-label">{branch ? t("Line-up of the branch") : t("Panel")}</div>
        {!branch && <a href="/panels">{t("All panels")}</a>}
      </div>
      <div class="panel-picker" ref={picker}>
        <Dropdown
          variant="wide"
          label={t("Panel")}
          value={panel?.id ?? ""}
          display={panel ? undefined : t("Take from a panel")}
          onChange={onPick}
          groups={panelGroups(meta.panels, space).map((g) => ({ label: g.own ? t("My panels") : t("Built-in"), options: g.panels.map((p) => ({ value: p.id, label: pt(p.name) })) }))}
        />
      </div>
      <MissingAgents names={missingAgents({ participants: seats, moderator }, off)} />
      {seats.map((s, i) => {
        const role = roleOf(s.role);
        const name = seatTitle({ role: { title: role?.title ?? s.role }, number: numbers[i] });
        const side = s.stance ? t("side: {side}", { side: pt(stanceTitles[s.stance] ?? s.stance) }) : "";
        return (
          <div class={`seat-line enter${hot === i ? " hot" : ""}`} onMouseEnter={() => onHot?.(i)} onMouseLeave={() => onHot?.(null)} data-seat={i} key={`${panel?.id ?? ""}:${i}`} style={`--i:${i}`}>
            <SeatAvatar role={role ?? { title: s.role }} color={colors[i]} size={36} />
            <div class="who">
              <div class="who-name">
                <RoleSelect value={s.role} display={name} roles={meta.roles} label={t("Participant {n} role", { n: i + 1 })} onChange={(r) => edit(i, { role: r })} onEditRoles={onEditRoles} />
                {branch && !branch.keeps[i] && <span class="new-pill">{t("new")}</span>}
              </div>
              <span>{[side, branch ? (branch.keeps[i] ? t("keeps their answers") : t("answers from scratch")) : side ? "" : (pt(role?.summary) ?? "")].filter(Boolean).join(" · ")}</span>
            </div>
            <SeatModelSelect provider={s.provider} model={s.model} label={t("Model: {role}", { role: name })} onChange={(provider, model) => edit(i, { provider, model })} />
            <button
              type="button"
              class="seat-remove"
              aria-label={t("Remove {role}", { role: name })}
              title={seats.length <= 2 ? t("At least two participants are needed") : t("Remove participant")}
              disabled={seats.length <= 2}
              onClick={() => onSeats(withoutSeat(seats, i))}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        );
      })}
      <div class="seat-line">
        <SeatAvatar role="moderator" size={36} />
        <div class="who">
          <b>{t("Moderator")}</b>
          <span title={moderator.fallback ? t("Fallback: {who}", { who: providerLine(moderator.fallback) }) : undefined}>{t("does not vote, writes the report")}</span>
        </div>
        <ModelSelect provider={moderator.provider} preset={moderator.model} value={models["@moderator"] ?? ""} onChange={(v) => onModel("@moderator", v)} label={t("Moderator model")} />
        <span class="seat-gap" aria-hidden="true" />
      </div>
      <button
        type="button"
        class="menu-item accent"
        disabled={seats.length >= MAX_SEATS}
        title={seats.length >= MAX_SEATS ? t("No more than {n} participants", { n: MAX_SEATS }) : undefined}
        onClick={() => onSeats(withSeat(seats, newSeat(seats, meta.roles)))}
      >
        <Icon name="plus" size={16} stroke={2} />
        {t("Add participant")}
      </button>
      {changed && (
        <div class="lineup-bar enter">
          <span class="grow" role="status">
            {branch?.problem ?? t("Line-up changed")}
          </span>
          <button
            type="button"
            class="lineup-reset"
            onClick={() => {
              onReset();
              // This button goes away with the bar: keep the focus in the menu.
              picker.current?.querySelector("button")?.focus();
            }}
          >
            {branch ? t("Put it back") : t("Reset")}
          </button>
          {onSave && (
            <button type="button" class="btn mint small" onClick={onSave}>
              {t("Save as a panel…")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
