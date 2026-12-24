import { useRef } from "preact/hooks";
import { t } from "../i18n";
import { pt } from "../i18n/presets";
import { initials, providerLine, seatColor } from "../model";
import { type LineupSeat, panelGroups } from "../lineup";
import { missingAgents, useDisconnected } from "../panels";
import type { Meta, MetaPanel, Space } from "../types";
import { Dropdown } from "./Dropdown";
import { ModelSelect } from "./ModelSelect";
import { MissingAgents } from "./PanelForm";
import { MAX_SEATS, newSeat, RoleSelect, SeatModelSelect, uniqueId } from "./PanelEditor";
import { Icon } from "./icons";

export function PanelMenu({
  meta,
  panel,
  scenario,
  seats,
  changed,
  models,
  onPick,
  onReset,
  onSeats,
  onModel,
  onEditRoles,
  space,
  onSave,
}: {
  meta: Meta;
  panel: MetaPanel;
  scenario: string;
  seats: LineupSeat[];
  /** The line-up or the moderator is not as the panel says. */
  changed: boolean;
  models: Record<string, string>;
  onPick: (id: string) => void;
  /** Back to the panel's own line-up. */
  onReset: () => void;
  onSeats: (s: LineupSeat[]) => void;
  onModel: (key: string, v: string) => void;
  onEditRoles: () => void;
  /** Its own panels come first. */
  space: Space | null;
  /** Save the line-up as a panel. */
  onSave: () => void;
}) {
  const off = useDisconnected();
  const stanceTitles = meta.scenarios.find((s) => s.id === scenario)?.stances ?? {};
  const roleOf = (id: string) => meta.roles.find((r) => r.id === id);
  const picker = useRef<HTMLDivElement>(null);
  const edit = (i: number, change: Partial<LineupSeat>) => {
    const next = seats.map((s, j) => (j === i ? { ...s, ...change } : s));
    if (change.role) next[i] = { ...next[i]!, id: next[i]!.stance ? next[i]!.id : uniqueId(change.role, next, next[i]!.id) };
    onSeats(next);
  };
  return (
    <div class="menu" style="top:calc(100% + 6px);left:44px;width:min(460px, calc(100% - 44px))" role="dialog" aria-label={t("Participants")}>
      <div class="panel-head">
        <div class="menu-label">{t("Panel")}</div>
        <a href="/panels">{t("All panels")}</a>
      </div>
      <div class="panel-picker" ref={picker}>
        <Dropdown
          variant="wide"
          label={t("Panel")}
          value={panel.id}
          onChange={onPick}
          groups={panelGroups(meta.panels, space).map((g) => ({ label: g.own ? t("My panels") : t("Built-in"), options: g.panels.map((p) => ({ value: p.id, label: pt(p.name) })) }))}
        />
      </div>
      <MissingAgents names={missingAgents({ participants: seats, moderator: panel.moderator }, off)} />
      {seats.map((s, i) => {
        const role = roleOf(s.role);
        return (
          <div class="seat-line enter" key={`${panel.id}:${i}`} style={`--i:${i}`}>
            <span class="avatar" aria-hidden="true" style={`background:${seatColor(i)}`}>
              {initials(pt(role?.title) ?? s.role)}
            </span>
            <div class="who">
              <RoleSelect value={s.role} roles={meta.roles} label={t("Participant {n} role", { n: i + 1 })} onChange={(r) => edit(i, { role: r })} onEditRoles={onEditRoles} />
              <span>{s.stance ? t("side: {side}", { side: pt(stanceTitles[s.stance] ?? s.stance) }) : (pt(role?.summary) ?? "")}</span>
            </div>
            <SeatModelSelect provider={s.provider} model={s.model} label={t("Model: {role}", { role: pt(role?.title) ?? s.role })} onChange={(provider, model) => edit(i, { provider, model })} />
            <button
              type="button"
              class="seat-remove"
              aria-label={t("Remove {role}", { role: pt(role?.title) ?? s.role })}
              title={seats.length <= 2 ? t("At least two participants are needed") : t("Remove participant")}
              disabled={seats.length <= 2}
              onClick={() => onSeats(seats.filter((_, j) => j !== i))}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        );
      })}
      <div class="seat-line">
        <span class="avatar mod" aria-hidden="true">
          {t("M")}
        </span>
        <div class="who">
          <b>{t("Moderator")}</b>
          <span title={panel.moderator.fallback ? t("Fallback: {who}", { who: providerLine(panel.moderator.fallback) }) : undefined}>{t("does not vote, writes the report")}</span>
        </div>
        <ModelSelect provider={panel.moderator.provider} preset={panel.moderator.model} value={models["@moderator"] ?? ""} onChange={(v) => onModel("@moderator", v)} label={t("Moderator model")} />
        <span class="seat-gap" aria-hidden="true" />
      </div>
      <button
        type="button"
        class="menu-item accent"
        disabled={seats.length >= MAX_SEATS}
        title={seats.length >= MAX_SEATS ? t("No more than {n} participants", { n: MAX_SEATS }) : undefined}
        onClick={() => onSeats([...seats, newSeat(seats, meta.roles)])}
      >
        <Icon name="plus" size={16} stroke={2} />
        {t("Add participant")}
      </button>
      {changed && (
        <div class="lineup-bar enter">
          <span class="grow" role="status">
            {t("Line-up changed")}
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
            {t("Reset")}
          </button>
          <button type="button" class="btn mint small" onClick={onSave}>
            {t("Save as a panel…")}
          </button>
        </div>
      )}
    </div>
  );
}
