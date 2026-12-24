import { shortError } from "../errors";
import { useMemo, useState } from "preact/hooks";
import { api } from "../api";
import type { ContextPhase, LibrarianState } from "../model";
import { budgetLabel, spaceLetter } from "../spaces";
import type { PackItem, ReviewItem } from "../types";
import { t, tn } from "../i18n";

const kb = (b: number) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(b < 10 * 1024 ? 1 : 0)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

type Row = Omit<PackItem, "bytes"> & { bytes: number | null; on: boolean; key: string };

const isAssetPath = (p: string) => /\.(png|jpe?g|webp|gif|svg|pdf)$/i.test(p);

const tagOf = (p: string, asset?: boolean): [string, string] => {
  const base = p.split("/").at(-1)!.toLowerCase();
  if (asset || /\.(png|jpe?g|webp|gif|svg|pdf)$/i.test(base)) return [base.endsWith(".pdf") ? t("PDF · outside the limit") : t("image · outside the limit"), "t-asset"];
  if (base.startsWith("readme")) return [t("overview"), "t-overview"];
  if (/(^|\/)(adr|adrs|decisions?)\//i.test(p)) return [t("decision"), "t-decision"];
  if (/\.(md|mdx|rst|adoc|txt)$/i.test(p)) return [t("documentation"), "t-doc"];
  if (/^(package\.json|pyproject\.toml|requirements\.txt|go\.mod|cargo\.toml|gemfile|pom\.xml|build\.gradle(\.kts)?|composer\.json|package\.swift)$/i.test(base)) return [t("dependencies"), "t-deps"];
  return [t("code"), "t-code"];
};

/** Parses "docs/a.md" or "docs/a.md:40-80". */
function parseAdd(s: string): { path: string; lines?: { from: number; to: number } } | null {
  const m = /^\s*([^:]+?)(?::(\d+)\s*-\s*(\d+))?\s*$/.exec(s);
  if (!m) return null;
  const path = m[1]!.replace(/^\.\//, "");
  if (!m[2]) return { path };
  const from = Number(m[2]);
  const to = Number(m[3]);
  return from >= 1 && to >= from ? { path, lines: { from, to } } : null;
}

const STEPS = ["Snapshot and index", "Picking for the question", "Notes on the files"];

function stepIndex(l: LibrarianState): number {
  return l.stage === "waiting" || l.stage === "indexing" ? 0 : l.stage === "selecting" ? 1 : 3;
}

const cfgLine = (l: LibrarianState) => `${l.selection === "librarian" ? t("librarian") : t("keyword search")} · ${t("limit {size}", { size: budgetLabel(l.budgetKb) })} · ${l.assets ? t("images and PDFs allowed") : t("text only")}`;

/** While the librarians work: one card per space with its own steps. */
export function LibrarianCards({ context, colorOf }: { context: ContextPhase; colorOf: (space: string) => string }) {
  const done = context.spaces.filter((l) => l.stage === "ready" || l.stage === "failed").length;
  return (
    <div class="libs enter">
      {context.spaces.map((l) => {
        const step = stepIndex(l);
        const p = l.preview;
        const status =
          l.stage === "ready"
            ? `${t("ready")} · ${tn(p?.items.length ?? 0, "{n} file", "{n} files")}`
            : l.stage === "failed"
              ? t("failed")
              : t("step {n} of {total}", { n: step + 1, total: 3 });
        return (
          <section class={`lib-card${l.stage === "ready" ? " ready" : ""}${l.stage === "failed" ? " failed" : ""}`} key={l.id} aria-label={t("Librarian of space {name}", { name: l.name })}>
            <header>
              <span class="space-badge" style={`width:30px;height:30px;font-size:15px;background:${colorOf(l.id)}`} aria-hidden="true">
                {spaceLetter(l.name)}
              </span>
              <span class="grow col-text">
                <b>{t("Librarian of space {name}", { name: l.name })}</b>
                <span class="muted">{cfgLine(l)}</span>
              </span>
              <span class={`lib-status${l.stage === "ready" ? " ok" : ""}`}>{status}</span>
            </header>
            <div class="lib-bar" aria-hidden="true">
              <div style={`width:${l.stage === "ready" || l.stage === "failed" ? 100 : Math.max(8, step * 33 + 12)}%`} class={l.stage === "failed" ? "bad" : l.stage === "ready" ? "ok" : ""} />
            </div>
            {l.stage === "failed" ? (
              <div class="lib-step bad">{shortError(l.error ?? "", t)}</div>
            ) : (
              STEPS.map((title, n) => {
                const state = n < step ? "done" : n === step ? "now" : "todo";
                const note =
                  n === 0 && l.files !== undefined
                    ? tn(l.files, "{n} file", "{n} files")
                    : n === 1 && p
                      ? t("{used} of {size}", { used: kb(p.items.filter((x) => !x.asset).reduce((a, x) => a + x.bytes, 0)), size: budgetLabel(p.budgetKb) })
                      : "";
                return (
                  <div class={`lib-step ${state}`} key={title}>
                    <span class="mark" aria-hidden="true">
                      {state === "done" ? "✓" : state === "now" ? <span class="live" /> : "○"}
                    </span>
                    <span class="grow">
                      {n === 0 && p?.project.commit ? `${t(title)}: ${p.project.branch ?? "detached"} · ${p.project.commit.slice(0, 7)}` : t(title)}
                    </span>
                    <span class="muted">{note}</span>
                  </div>
                );
              })
            )}
          </section>
        );
      })}
      {context.phase === "preparing" && (
        <p class="lib-note">
          {context.spaces.length > 1
            ? t("Each librarian works separately, with its own settings and its space's limit. The file list opens when they all finish ({done} of {total} done).", { done, total: context.spaces.length })
            : t("The file list opens as soon as the librarian finishes.")}{" "}
          {t("You can go to another chat: the session will light up in the sidebar, and the app will send a notification.")}
        </p>
      )}
    </div>
  );
}

interface Group {
  lib: LibrarianState;
  rows: Row[];
  adding: string | null;
  addError: string | null;
  showDropped: boolean;
}

/** The review: what every participant will get, grouped by space, each with its own limit. */
export function ContextReviewCard({ id, context, participants, colorOf, onDone }: { id: string; context: ContextPhase; participants: number; colorOf: (space: string) => string; onDone: () => void }) {
  const ready = context.spaces.filter((l) => l.stage === "ready" && l.preview);
  const [groups, setGroups] = useState<Group[]>(() =>
    ready.map((lib) => ({ lib, rows: lib.preview!.items.map((it, n) => ({ ...it, on: true, key: `${n}` })), adding: null, addError: null, showDropped: false })),
  );
  const [busy, setBusy] = useState<"start" | "skip" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const failed = context.spaces.filter((l) => l.stage === "failed");
  const edit = (i: number, change: (g: Group) => Group) => setGroups((all) => all.map((g, j) => (j === i ? change(g) : g)));

  const totals = useMemo(
    () =>
      groups.map((g) => {
        const p = g.lib.preview!;
        const notes = p.agentNotes.enabled ? p.agentNotes.files.reduce((a, f) => a + f.bytes, 0) : 0;
        const text = g.rows.reduce((a, r) => a + (r.on && !r.asset ? (r.bytes ?? 0) : 0), 0) + notes;
        const assets = g.rows.filter((r) => r.on && r.asset);
        return { text, budget: p.budgetKb * 1024, assets: assets.length, assetBytes: assets.reduce((a, r) => a + (r.bytes ?? 0), 0) };
      }),
    [groups],
  );
  const anyOn = groups.some((g) => g.rows.some((r) => r.on) || g.lib.preview!.agentNotes.enabled);

  const send = async (skip: boolean) => {
    setBusy(skip ? "skip" : "start");
    setError(null);
    try {
      await api.approveContext(
        id,
        skip
          ? { skip: true }
          : {
              spaces: groups.map((g) => ({
                space: g.lib.id,
                items: g.rows.filter((r) => r.on).map((r): ReviewItem => ({ path: r.path, ...(r.lines ? { lines: r.lines } : {}), ...(r.by === "person" ? { reason: r.reason } : {}) })),
              })),
            },
      );
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  return (
    <section class="review-card enter" aria-label={t("Context for the participants")}>
      <header class="review-head">
        <h2>{t("Context for the participants")}</h2>
        <span class="muted">{t("The same for all {n} participants · the consilium has not started yet", { n: participants })}</span>
      </header>
      {failed.map((l) => (
        <div class="error" role="status" key={l.id}>
          {t("The librarian of space {name} failed: {error}. Its context will be missing.", { name: l.name, error: shortError(l.error ?? "", t) })}
        </div>
      ))}
      {groups.map((g, i) => {
        const p = g.lib.preview!;
        const tot = totals[i]!;
        const over = tot.text > tot.budget;
        const add = () => {
          const parsed = parseAdd(g.adding ?? "");
          if (!parsed) return edit(i, (x) => ({ ...x, addError: t("Format: path/to/file or path:40-80") }));
          edit(i, (x) => ({ ...x, rows: [...x.rows, { ...parsed, reason: t("added by you"), by: "person", bytes: null, on: true, key: `add-${x.rows.length}`, ...(isAssetPath(parsed.path) ? { asset: true } : {}) }], adding: null, addError: null }));
        };
        return (
          <div class="review-group" key={g.lib.id}>
            <div class="review-group-head">
              <span class="space-badge" style={`width:26px;height:26px;font-size:13px;background:${colorOf(g.lib.id)}`} aria-hidden="true">
                {spaceLetter(g.lib.name)}
              </span>
              <span class="grow col-text">
                <b>{g.lib.name}</b>
                <span class="muted mono" style="font-size:12px">
                  {p.project.commit ? `${p.project.branch ?? "detached"} · ${p.project.commit.slice(0, 7)}${p.project.dirty ? ` + ${t("uncommitted changes")}` : ""}` : t("not a git repository")}
                </span>
              </span>
              <div class="budget">
                <div>
                  <span>{t("Text")}</span>
                  <b class={over ? "bad" : ""}>
                    {t("{used} of {size}", { used: kb(tot.text), size: budgetLabel(p.budgetKb) })}
                  </b>
                </div>
                <div class="bar" aria-hidden="true">
                  <div class={over ? "bad" : ""} style={`width:${Math.min(100, Math.round((tot.text / tot.budget) * 100))}%`} />
                </div>
                {tot.assets > 0 && (
                  <span class="muted" style="font-size:12px">
                    + {tn(tot.assets, "{n} image or PDF", "{n} images or PDFs")} ({kb(tot.assetBytes)}) {t("outside the limit")}
                  </span>
                )}
              </div>
            </div>
            {p.fallbackReason && <div class="review-warn">{t("The librarian failed ({reason}), so the files were picked by keyword search. Check the list more carefully.", { reason: p.fallbackReason })}</div>}
            {p.summary && (
              <p class="review-summary">
                {p.summary} <span class="muted">· {t("the librarian's description, no judgements")}</span>
              </p>
            )}
            {g.rows.length === 0 && <div class="pack-row muted">{t("Nothing was picked. Add files by hand or start without context.")}</div>}
            {g.rows.map((r) => {
              const [tag, cls] = tagOf(r.path, r.asset);
              return (
                <div class="pack-row" key={r.key}>
                  <button
                    type="button"
                    class={`pack-check${r.on ? " on" : ""}`}
                    aria-pressed={r.on}
                    aria-label={r.on ? t("Remove {path}", { path: r.path }) : t("Restore {path}", { path: r.path })}
                    onClick={() => edit(i, (x) => ({ ...x, rows: x.rows.map((y) => (y.key === r.key ? { ...y, on: !y.on } : y)) }))}
                  >
                    {r.on ? "✓" : ""}
                  </button>
                  <div class="pack-main">
                    <div>
                      <span class={`mono${r.on ? "" : " struck"}`}>{r.path}</span>
                      {!r.asset && (
                        <span class="muted" style="font-size:12px">
                          {r.lines ? t("lines {from}–{to}", { from: r.lines.from, to: r.lines.to }) : t("whole")}
                        </span>
                      )}
                      <span class={`ptag ${cls}`}>{tag}</span>
                    </div>
                    <span class="reason">{r.reason}</span>
                  </div>
                  <span class="muted size">{r.bytes === null ? "—" : kb(r.bytes)}</span>
                </div>
              );
            })}
            {p.agentNotes.enabled &&
              p.agentNotes.files.map((f) => (
                <div class="pack-row" key={`note-${f.path}`}>
                  <span class="pack-check on" aria-hidden="true">
                    ✓
                  </span>
                  <div class="pack-main">
                    <div>
                      <span class="mono">{f.path}</span>
                      <span class="ptag t-notes">{t("agent notes")}</span>
                    </div>
                    <span class="reason">{t("As a separate section, marked “generated, may be outdated”.")}</span>
                  </div>
                  <span class="muted size">{kb(f.bytes)}</span>
                </div>
              ))}
            <div class="pack-row actions">
              {g.adding === null ? (
                <button type="button" class="btn ghost small dashed" onClick={() => edit(i, (x) => ({ ...x, adding: "" }))}>
                  + {t("Add a file or section")}
                </button>
              ) : (
                <div class="row" style="flex:1 1 100%">
                  <input
                    class="mono-input"
                    autoFocus
                    value={g.adding}
                    placeholder="docs/architecture.md:40-120"
                    onInput={(e) => edit(i, (x) => ({ ...x, adding: (e.target as HTMLInputElement).value }))}
                    onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), add())}
                  />
                  <button type="button" class="btn small" onClick={add}>
                    {t("Add")}
                  </button>
                  <button type="button" class="btn ghost small" onClick={() => edit(i, (x) => ({ ...x, adding: null, addError: null }))}>
                    {t("Cancel")}
                  </button>
                </div>
              )}
              {p.notIncluded.length > 0 && (
                <button type="button" class="btn ghost small" onClick={() => edit(i, (x) => ({ ...x, showDropped: !x.showDropped }))}>
                  {g.showDropped ? t("Hide the rejected") : t("Rejected: {n}", { n: p.notIncluded.length })}
                </button>
              )}
            </div>
            {g.addError && <div class="pack-row error">{g.addError}</div>}
            {g.showDropped && (
              <div class="pack-dropped">
                {p.notIncluded.map((n) => (
                  <span key={n.path}>
                    <span class="mono">{n.path}</span> · {n.reason}
                  </span>
                ))}
              </div>
            )}
            {over && <div class="review-warn">{t("The text exceeds the space's limit: the last files will not get in.")}</div>}
          </div>
        );
      })}
      {error && (
        <div class="error" role="alert">
          {error}
        </div>
      )}
      <footer class="review-foot">
        <span class="muted grow">{t("Participants see no other project files. Each pack's hash goes into the report.")}</span>
        <button type="button" class="btn ghost small" disabled={!!busy} onClick={() => void send(true)}>
          {busy === "skip" ? t("Starting…") : t("Without context")}
        </button>
        <button type="button" class="btn mint" disabled={!!busy || !anyOn || groups.length === 0} onClick={() => void send(false)}>
          {busy === "start" ? t("Starting…") : t("Approve and start")}
        </button>
      </footer>
    </section>
  );
}

/** After approval: one line per space with what went in. */
export function ApprovedContext({ context }: { context: ContextPhase }) {
  if (context.phase === "skipped") return <div class="ctx-done enter">{t("The consilium started without project context.")}</div>;
  return (
    <div class="ctx-done enter">
      {context.approved?.map((p) => (
        <span key={p.space}>
          <b>{p.name}</b>: {tn(p.entries, "{n} fragment", "{n} fragments")}, {t("{used} of {size}", { used: kb(p.bytes), size: budgetLabel(p.budgetKb) })}
          {p.assetBytes ? ` + ${t("{size} of images and PDFs", { size: kb(p.assetBytes) })}` : ""}
        </span>
      ))}
      <span class="muted">{t("Context approved; all participants got the same packs.")}</span>
    </div>
  );
}
