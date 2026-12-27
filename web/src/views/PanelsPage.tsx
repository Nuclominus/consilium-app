import { useRef, useState } from "preact/hooks";
import { useKept } from "../kept";
import { api } from "../api";
import { t, tn } from "../i18n";
import { pt } from "../i18n/presets";
import { initials, PROVIDER_NAMES } from "../model";
import { withTransition } from "../motion";
import { DEFAULT_PANEL, isOwn } from "../lineup";
import { draftOf, missingAgents, runsOf, useDisconnected } from "../panels";
import type { Meta, MetaPanel, PanelDraft, SessionSummary, Space } from "../types";
import { Icon } from "./icons";
import { MissingAgents, PanelForm, PanelSeats } from "./PanelForm";
import { depthLabel } from "./sessionOptions";
import { LIMIT_COLORS } from "../limitRows";
import { Skel } from "./Skeleton";

/** What the right side shows: a panel, or the form of a new one, empty or made from `from`. */
type View = { id: string } | { from: MetaPanel; name: string };

export function PanelsPage({ meta, metaError, sessions, space, onMetaChanged, onUse }: { meta: Meta | null; metaError: string | null; sessions: SessionSummary[]; space: Space | null; onMetaChanged: () => Promise<unknown>; onUse: (id: string) => void }) {
  const [picked, setPicked] = useKept<View | null>("panel", null);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  if (metaError) return <div class="empty error enter">{t("Could not load the panels: {error}", { error: metaError })}</div>;
  if (!meta)
    return (
      <div class="panels" aria-busy="true">
        <div class="panels-in">
          <Skel w="40%" h={28} r={8} />
          <Skel w="100%" h={320} r={16} />
        </div>
      </div>
    );

  const own = meta.panels.filter(isOwn);
  const builtin = meta.panels.filter((p) => !isOwn(p));
  const general = builtin.find((p) => p.id === DEFAULT_PANEL) ?? meta.panels[0];
  const shown = picked && "id" in picked ? meta.panels.find((p) => p.id === picked.id) : undefined;
  const making = picked && "from" in picked ? picked : null;
  const panel = making ? undefined : (shown ?? own[0] ?? general);
  const pick = (v: View | null) => {
    setError(null);
    withTransition(() => setPicked(v));
  };
  const show = async (id: string | null) => {
    await onMetaChanged();
    pick(id === null ? null : { id });
  };
  const importFile = async (f: File) => {
    setError(null);
    try {
      await show((await api.importPanel(await f.text())).id);
    } catch (e) {
      setError(t("{file} was not imported: {error}", { file: f.name, error: (e as Error).message }));
    }
  };

  return (
    <div class="panels">
      <div class="panels-in">
        <header>
          <h1>{t("Participant panels")}</h1>
          <p>{t("A saved line-up can be chosen for a new question or a series.")}</p>
        </header>
        <div class="panels-cols">
          <div class="panels-list">
            <h2 class="section-label">{t("My panels")}</h2>
            {own.map((p) => (
              <PanelCard key={p.id} p={p} on={p === panel} note={`${tn(p.participants.length, "{n} participant", "{n} participants")}, ${tn(runsOf(sessions, p.id), "{n} run", "{n} runs")}`} onPick={() => pick({ id: p.id })} />
            ))}
            {!own.length && <p class="muted panels-none">{t("None yet. Save a line-up from the participants menu of a question, or make one here.")}</p>}
            <h2 class="section-label">{t("Built-in")}</h2>
            {builtin.map((p) => (
              <PanelCard key={p.id} p={p} on={p === panel} note={p.participants.map((x) => pt(x.roleTitle)).join(", ")} onPick={() => pick({ id: p.id })} />
            ))}
            {error && (
              <div class="error enter" role="alert">
                {error}
              </div>
            )}
            <div class="panel-actions">
              {general && (
                <button type="button" class="btn small" onClick={() => pick({ from: general, name: "" })}>
                  <Icon name="plus" size={16} stroke={2} />
                  {t("New panel")}
                </button>
              )}
              <button type="button" class="btn ghost small" onClick={() => file.current?.click()}>
                {t("Import from YAML")}
              </button>
              <input
                ref={file}
                type="file"
                accept=".yaml,.yml"
                hidden
                aria-label={t("Import from YAML")}
                onChange={(e) => {
                  const input = e.target as HTMLInputElement;
                  const [f] = input.files ?? [];
                  if (f) void importFile(f);
                  // The same file can be chosen again after it is corrected.
                  input.value = "";
                }}
              />
            </div>
          </div>
          {making ? (
            <section class="card enter" key={`new:${making.from.id}:${making.name}`}>
              <h2>{t("New panel")}</h2>
              <PanelForm login meta={meta} space={space} initial={{ ...draftOf(making.from), name: making.name, spaces: [] }} onSave={async (d) => show((await api.createPanel({ ...d, from: making.from.id })).id)}>
                <button type="button" class="btn ghost small" onClick={() => pick(null)}>
                  {t("Cancel")}
                </button>
              </PanelForm>
            </section>
          ) : panel && isOwn(panel) ? (
            <OwnPanel key={`${panel.id}:${JSON.stringify(draftOf(panel))}`} meta={meta} panel={panel} space={space} onUse={() => onUse(panel.id)} onSaved={() => show(panel.id)} onDeleted={() => show(null)} />
          ) : (
            panel && <BuiltinPanel key={panel.id} meta={meta} panel={panel} onUse={() => onUse(panel.id)} onCopy={() => pick({ from: panel, name: copyName(panel, meta.panels) })} />
          )}
        </div>
      </div>
    </div>
  );
}

function copyName(p: MetaPanel, panels: MetaPanel[]): string {
  const names = new Set(panels.flatMap((x) => [x.name, pt(x.name)]).map((n) => n.toLowerCase()));
  const base = t("{name}, copy", { name: pt(p.name) });
  let name = base;
  for (let n = 2; names.has(name.toLowerCase()); n++) name = `${base} ${n}`;
  return name;
}

function PanelCard({ p, on, note, onPick }: { p: MetaPanel; on: boolean; note: string; onPick: () => void }) {
  return (
    <button type="button" class="panel-card enter" aria-pressed={on} onClick={onPick}>
      <span class="grow">
        <b>{pt(p.name)}</b>
        <span>{note}</span>
      </span>
      <span class="panel-agents" role="img" aria-label={[...new Set(p.participants.map((x) => PROVIDER_NAMES[x.provider]))].join(", ")}>
        {p.participants.map((x) => (
          <span key={x.id} class="avatar sm" style={`background:${LIMIT_COLORS[x.provider]}`} title={`${pt(x.roleTitle)} · ${PROVIDER_NAMES[x.provider]}`}>
            {initials(PROVIDER_NAMES[x.provider]!)}
          </span>
        ))}
      </span>
    </button>
  );
}

function OwnPanel({ meta, panel, space, onUse, onSaved, onDeleted }: { meta: Meta; panel: MetaPanel; space: Space | null; onUse: () => void; onSaved: () => Promise<unknown>; onDeleted: () => Promise<unknown> }) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const initial = draftOf(panel);
  const save = async (d: PanelDraft) => {
    await api.updatePanel(panel.id, d);
    await onSaved();
  };
  const remove = async () => {
    try {
      await api.deletePanel(panel.id);
      await onDeleted();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section class="card enter">
      <h2>{panel.name}</h2>
      <PanelForm login meta={meta} own={panel.id} space={space} initial={initial} onSave={save}>
        <button type="button" class="btn ghost small" onClick={onUse}>
          {t("New question")}
        </button>
        <span class="grow" />
        {!confirm && (
          <button type="button" class="btn ghost small" onClick={() => setConfirm(true)}>
            {t("Delete")}
          </button>
        )}
      </PanelForm>
      {confirm && (
        <div class="panel-confirm enter" role="group" aria-label={t("Delete the panel?")}>
          <span class="grow">{t("Delete the panel? Its chats, reports and series stay and go on working.")}</span>
          <button type="button" class="btn ghost small" onClick={() => setConfirm(false)}>
            {t("Cancel")}
          </button>
          <button type="button" class="btn small danger" onClick={() => void remove()}>
            {t("Delete")}
          </button>
        </div>
      )}
      {error && (
        <div class="error enter" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}

function BuiltinPanel({ meta, panel, onUse, onCopy }: { meta: Meta; panel: MetaPanel; onUse: () => void; onCopy: () => void }) {
  const draft = draftOf(panel);
  const off = useDisconnected(true);
  return (
    <section class="card enter">
      <h2>{pt(panel.name)}</h2>
      <div class="panel-form">
        <PanelSeats meta={meta} value={draft} />
        <MissingAgents names={missingAgents(draft, off)} />
        <p class="hint muted">
          {t("Default depth")}: {depthLabel(panel.depth).toLowerCase()}. {t("A built-in panel does not change. To set it up your way, make a copy.")}
        </p>
        <div class="panel-actions">
          <button type="button" class="btn small" onClick={onUse}>
            {t("New question")}
          </button>
          <button type="button" class="btn ghost small" onClick={onCopy}>
            {t("Make a copy")}
          </button>
        </div>
      </div>
    </section>
  );
}
