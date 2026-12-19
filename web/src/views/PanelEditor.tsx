import { useEffect, useMemo, useState } from "preact/hooks";
import { api } from "../api";
import { PROVIDER_NAMES } from "../model";
import type { Meta, MetaPanel, MetaRole, PanelParticipant, ProviderId, ProviderModels } from "../types";
import { Icon } from "./icons";
import { loadModels, plainModelName } from "./ModelSelect";
import { Dropdown } from "./Dropdown";
import { pt } from "../i18n/presets";
import { t } from "../i18n";

export const PROVIDERS: ProviderId[] = ["claude", "gemini", "gpt"];
export const MAX_SEATS = 6;

/** One seat of the line-up the person is building in the panel menu. */
export type LineupSeat = Required<Pick<PanelParticipant, "id" | "provider" | "role">> & Pick<PanelParticipant, "model" | "stance">;

export function lineupOf(panel: MetaPanel): LineupSeat[] {
  return panel.participants.map(({ id, provider, role, model, stance }) => ({ id, provider, role, ...(model ? { model } : {}), ...(stance ? { stance } : {}) }));
}

/** True when the line-up is the panel's own, so the request can leave it out. */
export function sameLineup(a: LineupSeat[], b: LineupSeat[]): boolean {
  const key = (s: LineupSeat) => [s.id, s.provider, s.role, s.model ?? "", s.stance ?? ""].join("|");
  return a.length === b.length && a.every((s, i) => key(s) === key(b[i]!));
}

/** A new seat: a role nobody holds yet, on the provider used least. */
export function newSeat(lineup: LineupSeat[], roles: MetaRole[]): LineupSeat {
  const held = new Set(lineup.map((s) => s.role));
  const role = roles.find((r) => !held.has(r.id))?.id ?? roles[0]?.id ?? "analyst";
  const uses = (p: ProviderId) => lineup.filter((s) => s.provider === p).length;
  const provider = [...PROVIDERS].sort((a, b) => uses(a) - uses(b))[0]!;
  return { id: uniqueId(role, lineup), provider, role };
}

export function uniqueId(base: string, lineup: LineupSeat[], self?: string): string {
  const clean = base.replace(/[^a-z0-9_-]/gi, "").toLowerCase() || "seat";
  const taken = new Set(lineup.filter((s) => s.id !== self).map((s) => s.id));
  if (!taken.has(clean)) return clean;
  let n = 2;
  while (taken.has(`${clean}-${n}`)) n++;
  return `${clean}-${n}`;
}

/**
 * Provider and model in one picker, like "Claude · sonnet". Lists come from the agents over ACP,
 * loaded once per page; until a list arrives, the provider's default model is offered.
 */
export function SeatModelSelect({ provider, model, onChange, label }: { provider: ProviderId; model?: string; onChange: (provider: ProviderId, model?: string) => void; label: string }) {
  const [lists, setLists] = useState<Partial<Record<ProviderId, ProviderModels>>>({});
  useEffect(() => {
    let live = true;
    for (const p of PROVIDERS) void loadModels(p).then((r) => live && setLists((l) => ({ ...l, [p]: r })));
    return () => {
      live = false;
    };
  }, []);
  const value = `${provider}:${model ?? ""}`;
  const groups = PROVIDERS.map((p) => {
    const list = lists[p];
    const name = PROVIDER_NAMES[p] ?? p;
    const current = list?.current ? plainModelName(list.models.find((m) => m.id === list.current)?.name ?? list.current) : null;
    const ids = new Set(list?.models.map((m) => m.id) ?? []);
    return {
      label: name,
      options: [
        { value: `${p}:`, label: `${name} · ${current ?? t("default model")}` },
        ...(p === provider && model && !ids.has(model) ? [{ value: `${p}:${model}`, label: `${name} · ${model}` }] : []),
        ...(list?.models ?? []).filter((m) => m.id !== list?.current).map((m) => ({ value: `${p}:${m.id}`, label: `${name} · ${plainModelName(m.name)}`, title: m.description ?? m.name })),
      ],
    };
  });
  return (
    <span class="model-pick">
      <Dropdown
        label={label}
        value={value}
        groups={groups}
        onChange={(v) => {
          const i = v.indexOf(":");
          onChange(v.slice(0, i) as ProviderId, v.slice(i + 1) || undefined);
        }}
      />
    </span>
  );
}

/** The role as a quiet select: the title reads like a label until it is opened. */
export function RoleSelect({ value, roles, onChange, label }: { value: string; roles: MetaRole[]; onChange: (id: string) => void; label: string }) {
  return (
    <Dropdown
      variant="quiet"
      label={label}
      value={value}
      onChange={onChange}
      groups={[{ options: [...(roles.some((r) => r.id === value) ? [] : [{ value, label: value }]), ...roles.map((r) => ({ value: r.id, label: pt(r.title) ?? r.id }))] }]}
    />
  );
}

const SOURCE_LABEL: Record<MetaRole["source"], string> = { builtin: "built-in", user: "your own", override: "changed" };

/** Roles editor: the person's roles live as YAML in ~/.config/consilium/roles and override shipped ones. */
export function RoleEditor({ meta, onClose, onSaved }: { meta: Meta; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const [selected, setSelected] = useState<string | null>(meta.roles[0]?.id ?? null);
  const role = useMemo(() => meta.roles.find((r) => r.id === selected) ?? null, [meta, selected]);
  const [form, setForm] = useState({ id: "", title: "", summary: "", prompt: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isNew = selected === null;

  useEffect(() => {
    setError(null);
    setForm(role ? { id: role.id, title: role.title, summary: role.summary, prompt: role.prompt } : { id: "", title: "", summary: "", prompt: "" });
  }, [role, isNew]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const usedBy = role ? meta.panels.filter((p) => p.participants.some((s) => s.role === role.id)).map((p) => p.name) : [];
  const idOk = /^[a-z0-9][a-z0-9_-]{0,63}$/.test(form.id);
  const taken = isNew && meta.roles.some((r) => r.id === form.id);
  const canSave = form.title.trim() && form.prompt.trim() && idOk && !taken && !busy;

  const run = async (fn: () => Promise<unknown>, next: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onSaved();
      setSelected(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = () => void run(() => api.saveRole(form.id, { title: form.title.trim(), summary: form.summary.trim() || undefined, prompt: form.prompt.trim() }), form.id);
  const remove = () => void run(() => api.deleteRole(form.id), role?.source === "override" ? form.id : (meta.roles.find((r) => r.id !== form.id)?.id ?? null));

  return (
    <div class="modal-back enter" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div class="modal role-editor" role="dialog" aria-modal="true" aria-label={t("Participant roles")}>
        <header class="modal-head">
          <h2>{t("Participant roles")}</h2>
          <button type="button" class="side-icon" aria-label={t("Close")} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <div class="role-cols">
          <nav class="role-list" aria-label={t("Roles")}>
            {meta.roles.map((r) => (
              <button type="button" key={r.id} class="menu-item col" aria-pressed={r.id === selected} onClick={() => setSelected(r.id)}>
                <span style="font-size:14px;font-weight:500">{pt(r.title)}</span>
                <span class="hint">
                  {pt(r.summary) || r.id}
                  {r.source !== "builtin" ? ` · ${t(SOURCE_LABEL[r.source])}` : ""}
                </span>
              </button>
            ))}
            <button type="button" class="menu-item accent" aria-pressed={isNew} onClick={() => setSelected(null)}>
              <Icon name="plus" size={16} stroke={2} />
              {t("New role")}
            </button>
          </nav>
          <form
            class="role-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (canSave) save();
            }}
          >
            <label>
              <span class="field-label">{t("Name")}</span>
              <input value={form.title} placeholder={t("For example, Lawyer")} onInput={(e) => setForm({ ...form, title: (e.target as HTMLInputElement).value })} />
            </label>
            {isNew && (
              <label>
                <span class="field-label">{t("Identifier (Latin letters, for YAML)")}</span>
                <input value={form.id} placeholder="lawyer" onInput={(e) => setForm({ ...form, id: (e.target as HTMLInputElement).value.toLowerCase() })} />
                {form.id && !idOk && <span class="hint bad">{t("Only lowercase Latin letters, digits, - and _")}</span>}
                {taken && <span class="hint bad">{t("This role already exists")}</span>}
              </label>
            )}
            <label>
              <span class="field-label">{t("In short, for the menu")}</span>
              <input value={form.summary} maxLength={120} placeholder={t("contracts, law, risks")} onInput={(e) => setForm({ ...form, summary: (e.target as HTMLInputElement).value })} />
            </label>
            <label class="grow-field">
              <span class="field-label">{t("Instruction for the participant")}</span>
              <textarea value={form.prompt} rows={8} placeholder={t("You are a lawyer. Assess the legal risks…")} onInput={(e) => setForm({ ...form, prompt: (e.target as HTMLTextAreaElement).value })} />
            </label>
            <div class="menu-note" style="padding:0">
              {role?.source === "builtin"
                ? t("A built-in role: changes are saved as your copy, and the original can be restored.")
                : role?.source === "override"
                  ? t("You changed a built-in role.")
                  : t("Your roles are kept in ~/.config/consilium/roles.")}
              {usedBy.length > 0 && ` ${t("Used by panels: {names}.", { names: usedBy.map((n) => pt(n)).join(", ") })}`}
            </div>
            {error && (
              <div class="error" role="alert">
                {error}
              </div>
            )}
            <div class="role-actions">
              <button type="submit" class="btn small" disabled={!canSave}>
                {busy ? t("Saving…") : t("Save")}
              </button>
              {role?.source === "override" && (
                <button type="button" class="btn ghost small" disabled={busy} onClick={remove}>
                  {t("Restore the built-in one")}
                </button>
              )}
              {role?.source === "user" && (
                <button type="button" class="btn ghost small" disabled={busy || usedBy.length > 0} title={usedBy.length ? t("Panels use this role") : undefined} onClick={remove}>
                  {t("Remove")}
                </button>
              )}
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
