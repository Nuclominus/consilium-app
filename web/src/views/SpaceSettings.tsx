import { Skel } from "./Skeleton";
import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { host } from "../host";
import { budgetLabel, budgetTokens, SpaceBadge } from "../spaces";
import type { ProjectPeek, Space, SpacesInfo } from "../types";
import { Icon } from "./icons";
import { t } from "../i18n";
import { Seg } from "./Seg";

/**
 * A space's own librarian: how it picks files, how much text it may take, whether images and
 * PDFs go along. Without `space` it adds a new one from a project folder first.
 */
export function SpaceSettings({ info, space, onClose, onSaved, onRemoved }: { info: SpacesInfo; space: Space | null; onClose: () => void; onSaved: (s: Space) => void; onRemoved: (id: string) => void }) {
  const [current, setCurrent] = useState<Space | null>(space);
  const [typed, setTyped] = useState("");
  const [peek, setPeek] = useState<ProjectPeek | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  useEffect(() => {
    if (!current) return;
    let live = true;
    setPeek(undefined);
    api.peekProject(current.path).then(
      (p) => live && setPeek(p),
      () => live && setPeek(null),
    );
    return () => {
      live = false;
    };
  }, [current?.path]);

  const add = async (path: string) => {
    const v = path.trim();
    if (!v) return;
    if (!v.startsWith("/")) return setError(t("A full folder path is needed, for example /Users/you/code/app"));
    setBusy(true);
    setError(null);
    try {
      const s = await api.addSpace({ path: v });
      setCurrent(s);
      onSaved(s);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const pick = async () => {
    const [dir] = (await host.pickPaths?.({ files: false, folders: true })) ?? [];
    if (dir) await add(dir);
  };
  const change = async (patch: Partial<Space>) => {
    if (!current) return;
    const before = current;
    setCurrent({ ...current, ...patch });
    setError(null);
    try {
      const s = await api.updateSpace(current.id, patch);
      setCurrent(s);
      onSaved(s);
    } catch (e) {
      setCurrent(before);
      setError((e as Error).message);
    }
  };
  const remove = async () => {
    if (!current) return;
    try {
      await api.removeSpace(current.id);
      onRemoved(current.id);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const lim = info.assetLimits;
  return (
    <div class="modal-back enter" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div class="modal space-modal" role="dialog" aria-modal="true" aria-label={current ? t("Space {name}", { name: current.name }) : t("New space")}>
        <header class="modal-head">
          <h2>
            {current ? (
              <span class="row" style="gap:10px">
                <SpaceBadge space={current} spaces={info.spaces.some((s) => s.id === current.id) ? info.spaces : [...info.spaces, current]} size={26} />
                {current.name}
              </span>
            ) : (
              t("New space")
            )}
          </h2>
          <button type="button" class="side-icon" aria-label={t("Close")} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <div class="space-body">
          {!current ? (
            <>
              <p class="muted" style="margin:0;line-height:1.5">
                {t("A space is a project folder. Its chats are grouped separately, and before each consilium the space's librarian picks files from the folder for the question. You check the list, and only then does the consilium start.")}
              </p>
              {host.pickPaths ? (
                <button type="button" class="btn" disabled={busy} onClick={() => void pick()}>
                  <Icon name="folder" size={16} /> {t("Choose the project folder…")}
                </button>
              ) : (
                <div class="menu-input" style="padding:0">
                  <label class="sr-only" for="space-path">
                    {t("Project folder")}
                  </label>
                  <input
                    id="space-path"
                    autoFocus
                    value={typed}
                    placeholder="/Users/you/code/project"
                    onInput={(e) => (setTyped((e.target as HTMLInputElement).value), setError(null))}
                    onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), void add(typed))}
                  />
                  <button type="button" class="btn small" disabled={busy || !typed.trim()} onClick={() => void add(typed)}>
                    {t("Add")}
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              <div class="space-path">
                <span class="mono">{current.path}</span>
                {peek === undefined && (
                  <span class="muted skel-line">
                    <Skel w="62%" h="0.95em" />
                  </span>
                )}
                {peek === null && <span class="muted">{t("Could not read the folder")}</span>}
                {peek && (
                  <span class="muted">
                    {peek.git ? `git · ${peek.git.branch ?? "detached"} · ${peek.git.commit.slice(0, 7)}` : t("not a git repository")} · {t("documents: {n}", { n: peek.docs })} · {t("files: {n}", { n: peek.files })}
                  </span>
                )}
              </div>
              <label class="field">
                <span class="field-label">{t("Name")}</span>
                <input value={current.name} maxLength={80} onChange={(e) => void change({ name: (e.target as HTMLInputElement).value })} />
              </label>

              <div class="field">
                <span class="field-label">{t("How to pick files")}</span>
                <Seg class="wide" role="radiogroup" aria-label={t("How to pick files")}>
                  <button type="button" role="radio" aria-checked={current.selection === "librarian"} onClick={() => void change({ selection: "librarian" })}>
                    {t("Librarian")}
                  </button>
                  <button type="button" role="radio" aria-checked={current.selection === "keyword"} onClick={() => void change({ selection: "keyword" })}>
                    {t("Keyword search")}
                  </button>
                </Seg>
                <span class="hint muted">{current.selection === "librarian" ? t("The moderator reads the project index, picks sections for the question and explains the choice.") : t("No model: faster, but less precise.")}</span>
              </div>

              <div class="field">
                <span class="field-label">{t("Text limit")} · {budgetLabel(current.budgetKb)}</span>
                <div class="budget-stops" role="radiogroup" aria-label={t("Text limit")}>
                  {info.budgets.map((kb) => (
                    <button type="button" key={kb} role="radio" aria-checked={current.budgetKb === kb} onClick={() => void change({ budgetKb: kb })}>
                      <b>{budgetLabel(kb)}</b>
                      <span>{budgetTokens(kb)}</span>
                    </button>
                  ))}
                </div>
                {current.budgetKb >= 1024 ? (
                  <span class="hint warn">
                    {t("Above 512 KB every participant needs a 1M-token context window. Claude and Gemini have it; in Codex (GPT) it has to be turned on, and the subscription limit runs out faster.")}
                  </span>
                ) : (
                  <span class="hint muted">{t("All participants get the same pack, so the limit counts for each of them.")}</span>
                )}
              </div>

              <label class="menu-row field-switch">
                <span>
                  {t("Images and PDFs outside the limit")}
                  <br />
                  <span class="hint muted">
                    {t("PNG, JPG, WEBP, GIF, SVG, PDF: screenshots, diagrams, mockups. Up to {files} files, each up to {mb} MB. They do not eat into the text limit, but the agents read them too.", { files: lim.files, mb: lim.fileMb })}
                  </span>
                </span>
                <input type="checkbox" role="switch" class="switch" checked={current.assets} onChange={(e) => void change({ assets: (e.target as HTMLInputElement).checked })} />
              </label>
              <label class="menu-row field-switch">
                <span>
                  {t("Agent notes")}
                  <br />
                  <span class="hint muted">{peek?.agentNotes.length ? peek.agentNotes.slice(0, 3).join(", ") : "CLAUDE.md, AGENTS.md, GEMINI.md"}: {t("as a separate section, the same for everyone")}</span>
                </span>
                <input type="checkbox" role="switch" class="switch" checked={current.agentNotes} onChange={(e) => void change({ agentNotes: (e.target as HTMLInputElement).checked })} />
              </label>

              <div class="space-actions">
                {confirmRemove ? (
                  <>
                    <span class="muted" style="font-size:13px;flex:1">{t("The space's chats stay in “Recent”; the folder does not change.")}</span>
                    <button type="button" class="btn ghost small" onClick={() => setConfirmRemove(false)}>
                      {t("Cancel")}
                    </button>
                    <button type="button" class="btn small danger" onClick={() => void remove()}>
                      {t("Remove")}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" class="btn ghost small" onClick={() => setConfirmRemove(true)}>
                      {t("Remove space")}
                    </button>
                    <span class="grow" />
                    <button type="button" class="btn small" onClick={onClose}>
                      {t("Done")}
                    </button>
                  </>
                )}
              </div>
            </>
          )}
          {error && (
            <div class="error" role="alert">
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
