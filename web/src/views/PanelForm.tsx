import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { t } from "../i18n";
import { pt } from "../i18n/presets";
import { PROVIDER_NAMES, seatTitle } from "../model";
import { numbered } from "../seats";
import { seatColors } from "../../../src/session/seat-colors.js";
import { withoutSeat, withSeat } from "../lineup";
import { alsoKept, missingAgents, moderatorWith, nameProblem, useDisconnected } from "../panels";
import type { Meta, PanelDraft, PanelParticipant, ProviderId, Space } from "../types";
import { loadModels, plainModelName } from "./ModelSelect";
import { MAX_SEATS, newSeat, RoleSelect, SeatModelSelect, uniqueId } from "./PanelEditor";
import { DEPTH_HINTS, DEPTHS } from "./sessionOptions";
import { Icon } from "./icons";
import { SeatAvatar } from "./SeatAvatar";
import { Seg } from "./Seg";
import { VoiceField } from "./Dictation";

/** "Claude · sonnet"; without a model of its own, the one the agent starts with. */
function AgentName({ provider, model }: { provider: ProviderId; model?: string }) {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void loadModels(provider).then((l) => {
      const id = model ?? l.current;
      if (live) setName(id ? plainModelName(l.models.find((m) => m.id === id)?.name ?? id) : null);
    });
    return () => {
      live = false;
    };
  }, [provider, model]);
  return (
    <span>
      {PROVIDER_NAMES[provider]} · {name ?? model ?? t("default model")}
    </span>
  );
}

export function MissingAgents({ names }: { names: string | null }) {
  if (!names) return null;
  return (
    <div class="panel-missing enter" role="status">
      {t("Not connected: {names}. Connect the agent or choose another one.", { names })} <a href="/welcome">{t("Agent settings")}</a>
    </div>
  );
}

/** Who sits at the table; with `onChange` every row can be changed. */
export function PanelSeats({ meta, value, onChange }: { meta: Meta; value: PanelDraft; onChange?: (d: PanelDraft) => void }) {
  /** Index of the seat being changed, or "moderator". */
  const [open, setOpen] = useState<number | "moderator" | null>(null);
  const seats = value.participants;
  const colors = seatColors(seats);
  const numbers = numbered(seats, (s) => `${s.role}|${s.stance ?? ""}`);
  const scenario = meta.scenarios.find((s) => s.id === value.scenario);
  const setSeats = (participants: PanelParticipant[]) => onChange?.({ ...value, participants });
  const change = (i: number, patch: Partial<PanelParticipant>) =>
    setSeats(
      seats.map((s, j) => {
        if (j !== i) return s;
        const next = { ...s, ...patch };
        // A seat with a side keeps its id: "pro" stays "pro" whatever the role.
        return patch.role && !s.stance ? { ...next, id: uniqueId(patch.role, seats, s.id) } : next;
      }),
    );
  const changeButton = (key: number | "moderator", who: string) =>
    onChange && (
      <button type="button" class="link-btn" aria-expanded={open === key} aria-label={open === key ? t("Done: {who}", { who }) : t("Change: {who}", { who })} onClick={() => setOpen(open === key ? null : key)}>
        {open === key ? t("Done") : t("Change")}
      </button>
    );
  return (
    <div class="panel-seats">
      {seats.map((s, i) => {
        const role = meta.roles.find((r) => r.id === s.role);
        const title = seatTitle({ role: { title: role?.title ?? s.role }, number: numbers[i] });
        const needed = !!s.stance && !!scenario?.requiresStances.includes(s.stance) && seats.filter((x) => x.stance === s.stance).length < 2;
        return (
          <div class="seat-line" key={i}>
            <SeatAvatar role={role ?? { title: s.role }} color={colors[i]} size={36} />
            {open === i ? (
              <>
                <div class="who enter">
                  <RoleSelect value={s.role} display={title} roles={meta.roles} label={t("Participant {n} role", { n: i + 1 })} onChange={(r) => change(i, { role: r })} />
                </div>
                <SeatModelSelect provider={s.provider} model={s.model} label={t("Model: {role}", { role: title })} onChange={(provider, model) => change(i, { provider, model })} />
                <button
                  type="button"
                  class="seat-remove shown"
                  aria-label={t("Remove {role}", { role: title })}
                  title={seats.length <= 2 ? t("At least two participants are needed") : needed ? t("The scenario needs this side") : t("Remove participant")}
                  disabled={seats.length <= 2 || needed}
                  onClick={() => (setOpen(null), setSeats(withoutSeat(seats, i)))}
                >
                  <Icon name="close" size={14} />
                </button>
              </>
            ) : (
              <div class="who">
                <b>
                  {title}
                  {s.stance ? ` · ${t("side: {side}", { side: pt(scenario?.stances[s.stance] ?? s.stance) })}` : ""}
                </b>
                <AgentName provider={s.provider} model={s.model} />
              </div>
            )}
            {changeButton(i, title)}
          </div>
        );
      })}
      <div class="seat-line">
        <SeatAvatar role="moderator" size={36} />
        <div class="who">
          <b>{t("Moderator")}</b>
          {open === "moderator" ? <span>{t("does not vote, writes the report")}</span> : <AgentName provider={value.moderator.provider} model={value.moderator.model} />}
        </div>
        {open === "moderator" && (
          <SeatModelSelect provider={value.moderator.provider} model={value.moderator.model} label={t("Moderator model")} onChange={(provider, model) => onChange?.({ ...value, moderator: moderatorWith(value.moderator, provider, model) })} />
        )}
        {changeButton("moderator", t("Moderator"))}
      </div>
      {onChange && (
        <button
          type="button"
          class="menu-item accent"
          disabled={seats.length >= MAX_SEATS}
          title={seats.length >= MAX_SEATS ? t("No more than {n} participants", { n: MAX_SEATS }) : undefined}
          onClick={() => {
            setSeats(withSeat(seats, newSeat(seats, meta.roles)));
            setOpen(seats.length);
          }}
        >
          <Icon name="plus" size={16} stroke={2} />
          {t("Add participant")}
        </button>
      )}
    </div>
  );
}

/** Name, participants, moderator and depth of a panel: a new one, or the person's own being changed. */
export function PanelForm({
  meta,
  initial,
  own,
  space,
  login,
  onSave,
  onOnce,
  children,
}: {
  meta: Meta;
  initial: PanelDraft;
  /** Id of the panel being changed; absent for a new one. */
  own?: string;
  space: Space | null;
  /** Also check whether the agents are signed in. */
  login?: boolean;
  onSave: (d: PanelDraft) => Promise<unknown>;
  /** Use the line-up for the next question without saving it. */
  onOnce?: (d: PanelDraft) => void;
  /** More actions, next to the save button. */
  children?: ComponentChildren;
}) {
  const [draft, setDraft] = useState(initial);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const off = useDisconnected(login);
  const problem = nameProblem(draft.name, meta.panels, own);
  const changed = !own || JSON.stringify(draft) !== JSON.stringify(initial);
  const update = (d: PanelDraft) => {
    setError(null);
    setDraft(d);
  };
  const save = async () => {
    setTouched(true);
    if (problem || busy || !changed) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({ ...draft, name: draft.name.trim() });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      class="panel-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label class="field">
        <span class="field-label">{t("Panel name")}</span>
        <VoiceField>
          <input
            data-voice="text"
            aria-label={t("Panel name")}
            value={draft.name}
            maxLength={80}
            autoFocus={!own}
            placeholder={t("For example, Product review")}
            aria-invalid={touched && !!problem}
            onInput={(e) => {
              setTouched(true);
              update({ ...draft, name: (e.target as HTMLInputElement).value });
            }}
          />
        </VoiceField>
        {touched && problem && <span class="hint bad enter">{problem === "empty" ? t("Give the panel a name") : t("A panel with this name already exists")}</span>}
      </label>
      <div class="field">
        <span class="field-label">{t("Participants")}</span>
        <PanelSeats meta={meta} value={draft} onChange={update} />
        <MissingAgents names={missingAgents(draft, off)} />
      </div>
      <div class="field">
        <span class="field-label">{t("Default depth")}</span>
        <Seg class="wide" role="group" aria-label={t("Default depth")}>
          {DEPTHS.map((d) => (
            <button type="button" key={d.id} aria-pressed={d.id === draft.depth} onClick={() => update({ ...draft, depth: d.id })}>
              {t(d.label)}
            </button>
          ))}
        </Seg>
        <span class="hint muted">{t(DEPTH_HINTS[draft.depth])}</span>
      </div>
      {space && (
        <label class="panel-offer">
          <input
            type="checkbox"
            checked={draft.spaces.includes(space.id)}
            onChange={(e) => update({ ...draft, spaces: (e.target as HTMLInputElement).checked ? [...draft.spaces, space.id] : draft.spaces.filter((x) => x !== space.id) })}
          />
          {t("Offer this panel in the space “{name}”", { name: space.name })}
        </label>
      )}
      <p class="hint muted">{t("The panel also keeps: {list}", { list: alsoKept(draft, meta) })}</p>
      {error && (
        <div class="error enter" role="alert">
          {t("The panel was not saved: {error}", { error })}
        </div>
      )}
      <div class="panel-actions">
        <button type="submit" class="btn small" disabled={busy || !changed || (touched && !!problem)}>
          {busy ? t("Saving…") : t("Save panel")}
        </button>
        {onOnce && (
          <button type="button" class="btn ghost small" disabled={busy} onClick={() => onOnce(draft)}>
            {t("Only for this run")}
          </button>
        )}
        {children}
      </div>
    </form>
  );
}

/** "Save the current line-up" over the home screen, so the question being written stays. */
export function SavePanelDialog({ onClose, ...form }: { onClose: () => void } & Pick<Parameters<typeof PanelForm>[0], "meta" | "initial" | "space" | "onSave" | "onOnce">) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector(".dropdown-list") && onClose();
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div class="modal-back enter" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div class="modal panel-modal" role="dialog" aria-modal="true" aria-label={t("Save the current line-up")}>
        <header class="modal-head">
          <h2>{t("Save the current line-up")}</h2>
          <button type="button" class="side-icon" aria-label={t("Close")} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <PanelForm {...form} />
      </div>
    </div>
  );
}
