import type { ComponentChildren } from "preact";
import { useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import { api } from "../api";
import { PROVIDER_NAMES } from "../model";
import type { LineupSeat } from "../lineup";
import type { Meta, MetaRole, ProviderId, ProviderModels } from "../types";
import { Icon } from "./icons";
import { loadModels, plainModelName } from "./ModelSelect";
import { Dropdown } from "./Dropdown";
import { RoleIcon } from "./SeatAvatar";
import { findIcons, roleIcon, type RoleIconName } from "../roleIcons";
import { ICON_WORDS } from "../i18n/iconWords";
import { pt } from "../i18n/presets";
import { lang, t } from "../i18n";
import { VoiceField } from "./Dictation";

export const PROVIDERS: ProviderId[] = ["claude", "gemini", "gpt"];
export const MAX_SEATS = 6;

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
export function RoleSelect({ value, display, roles, onChange, label, onEditRoles }: { value: string; display?: string; roles: MetaRole[]; onChange: (id: string) => void; label: string; onEditRoles?: () => void }) {
  return (
    <Dropdown
      variant="quiet"
      display={display}
      label={label}
      value={value}
      onChange={onChange}
      action={onEditRoles && { label: t("Edit roles…"), run: onEditRoles }}
      groups={[{ options: [...(roles.some((r) => r.id === value) ? [] : [{ value, label: value }]), ...roles.map((r) => ({ value: r.id, label: pt(r.title) ?? r.id, icon: <RoleIcon name={roleIcon(r)} size={17} /> }))] }]}
    />
  );
}

/** The role's icon as a button, and under it a searchable grid of icons. */
function IconField({ value, onChange, children }: { value: RoleIconName; onChange: (n: RoleIconName) => void; children: ComponentChildren }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const id = useId();
  const found = findIcons(query);
  /** One stop for Tab; arrows move inside the grid. */
  const stop = found.includes(value) ? value : found[0];
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const move = (e: KeyboardEvent) => {
    const all = [...(grid.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const perRow = all.filter((b) => b.offsetTop === all[0]!.offsetTop).length;
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: perRow, ArrowUp: -perRow }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    all[Math.max(0, Math.min(all.length - 1, at + step))]?.focus();
  };
  return (
    <div class="icon-field" onKeyDown={(e) => open && e.key === "Escape" && (e.stopPropagation(), close())}>
      <span class="field-label">{t("Icon and name")}</span>
      <div class="icon-row">
        <button type="button" ref={button} class="role-icon-btn" aria-expanded={open} aria-controls={id} aria-label={t("Role icon: {name}", { name: ICON_WORDS[value][lang()] })} title={t("Choose an icon")} onClick={() => setOpen(!open)}>
          <RoleIcon name={value} size={23} />
        </button>
        {children}
      </div>
      {open && (
        <div class="icon-pick enter" id={id}>
          <VoiceField>
            <input data-voice="search" type="search" value={query} aria-label={t("Search icons")} placeholder={t("Search: money, law, design")} onInput={(e) => setQuery((e.target as HTMLInputElement).value)} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} />
          </VoiceField>
          <div class="icon-grid" ref={grid} role="group" aria-label={t("Icons")} onKeyDown={move}>
            {found.map((n) => (
              <button type="button" key={n} aria-pressed={n === value} tabIndex={n === stop ? 0 : -1} aria-label={ICON_WORDS[n][lang()]} title={ICON_WORDS[n][lang()]} onClick={() => onChange(n)}>
                <RoleIcon name={n} size={21} />
              </button>
            ))}
            {found.length === 0 && <span class="hint" role="status">{t("Nothing found")}</span>}
          </div>
        </div>
      )}
    </div>
  );
}

const SOURCE_LABEL: Record<MetaRole["source"], string> = { builtin: "built-in", user: "your own", override: "changed" };

type RoleForm = { id: string; title: string; summary: string; prompt: string; icon?: string };
const EMPTY_ROLE: RoleForm = { id: "", title: "", summary: "", prompt: "" };

/** Roles editor: the person's roles live as YAML in ~/.config/consilium/roles and override shipped ones. */
export function RoleEditor({ meta, onClose, onSaved }: { meta: Meta; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const [selected, setSelected] = useState<string | null>(meta.roles[0]?.id ?? null);
  const role = useMemo(() => meta.roles.find((r) => r.id === selected) ?? null, [meta, selected]);
  const [form, setForm] = useState<RoleForm>(EMPTY_ROLE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isNew = selected === null;

  useEffect(() => {
    setError(null);
    setForm(role ? { id: role.id, title: role.title, summary: role.summary, prompt: role.prompt, icon: role.icon } : EMPTY_ROLE);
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
  const save = () => void run(() => api.saveRole(form.id, { title: form.title.trim(), summary: form.summary.trim() || undefined, prompt: form.prompt.trim(), icon: roleIcon(form) }), form.id);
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
              <button type="button" key={r.id} class="menu-item role-item" aria-pressed={r.id === selected} title={pt(r.summary) || r.id} onClick={() => setSelected(r.id)}>
                <RoleIcon name={roleIcon(r)} size={18} />
                <span class="grow one-line">{pt(r.title)}</span>
                <span class="hint">{t(SOURCE_LABEL[r.source])}</span>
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
            <IconField key={selected ?? "new"} value={roleIcon(form)} onChange={(icon) => setForm({ ...form, icon })}>
              <VoiceField>
                <input data-voice="text" value={form.title} aria-label={t("Name")} placeholder={t("For example, Lawyer")} onInput={(e) => setForm({ ...form, title: (e.target as HTMLInputElement).value })} />
              </VoiceField>
            </IconField>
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
              <VoiceField>
                <input data-voice="text" aria-label={t("In short, for the menu")} value={form.summary} maxLength={120} placeholder={t("contracts, law, risks")} onInput={(e) => setForm({ ...form, summary: (e.target as HTMLInputElement).value })} />
              </VoiceField>
            </label>
            <label class="grow-field">
              <span class="field-label">{t("Instruction for the participant")}</span>
              <VoiceField>
                <textarea data-voice="text" aria-label={t("Instruction for the participant")} value={form.prompt} rows={8} placeholder={t("You are a lawyer. Assess the legal risks…")} onInput={(e) => setForm({ ...form, prompt: (e.target as HTMLTextAreaElement).value })} />
              </VoiceField>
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
