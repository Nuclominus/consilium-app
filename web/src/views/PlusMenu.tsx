import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../api";
import { host } from "../host";
import { locale, t } from "../i18n";
import { chatTitle } from "../model";
import type { SessionSummary } from "../types";
import { useContextItems } from "./ContextPicker";
import { Skel } from "./Skeleton";
import { Icon } from "./icons";
import type { PreviousSession } from "./sessionOptions";

/** "+": files, folders, links, an earlier session. Projects are spaces (sidebar) and @-mentions. */
export function PlusMenu({
  ctx,
  previous,
  onPrevious,
  onRepeat,
  onClose,
  up,
}: {
  ctx: ReturnType<typeof useContextItems>;
  previous?: PreviousSession[];
  onPrevious?: (p: PreviousSession) => void;
  onRepeat?: () => void;
  onClose: () => void;
  up?: boolean;
}) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [finished, setFinished] = useState<SessionSummary[] | null>(null);
  useEffect(() => {
    if (!sessionsOpen || finished) return;
    void api.sessions().then(
      (l) => setFinished(l.filter((s) => s.hasReport && s.status !== "running").slice(0, 8)),
      () => setFinished([]),
    );
  }, [sessionsOpen]);
  const [text, setText] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const fromInput = (e: Event) => {
    const el = e.target as HTMLInputElement;
    ctx.addFiles([...(el.files ?? [])].map((file) => ({ rel: file.webkitRelativePath || file.name, file })));
    el.value = "";
    onClose();
  };
  const pick = async (folders: boolean) => {
    if (!host.pickPaths) return (folders ? folderInput : filesInput).current?.click();
    const paths = await host.pickPaths({ files: !folders, folders });
    if (paths.length) ctx.addPaths(paths);
    onClose();
  };
  const submit = () => {
    const err = ctx.addText(text);
    setHint(err);
    if (!err) {
      setText("");
      onClose();
    }
  };

  return (
    <div class={`menu${up ? " up" : ""}`} style={up ? "bottom:calc(100% + 8px);left:0;width:300px" : "top:calc(100% + 6px);left:0;width:300px"} role="menu">
      <button type="button" class="menu-item" role="menuitem" onClick={() => void pick(false)}>
        <Icon name="file" />
        <span class="grow">{t("Files")}</span>
        <span class="hint">{t("PDFs, documents, code")}</span>
      </button>
      <button type="button" class="menu-item" role="menuitem" onClick={() => void pick(true)}>
        <Icon name="folder" />
        <span class="grow">{t("Folder")}</span>
      </button>
      <button type="button" class="menu-item" role="menuitem" aria-expanded={linkOpen} onClick={() => setLinkOpen(!linkOpen)}>
        <Icon name="link" />
        <span class="grow">{t("Link or path")}</span>
      </button>
      {linkOpen && (
        <>
          <div class="menu-input enter">
            <label class="sr-only" for="ctx-link">
              {t("Link or path")}
            </label>
            <input
              id="ctx-link"
              autoFocus
              value={text}
              placeholder={t("https://… or /path/to/file")}
              onInput={(e) => (setText((e.target as HTMLInputElement).value), setHint(null))}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <button type="button" class="btn small" onClick={submit} disabled={!text.trim()}>
              {t("Add")}
            </button>
          </div>
          {hint && <div class="menu-note bad">{hint}</div>}
        </>
      )}
      {onPrevious && (
        <>
          <button type="button" class="menu-item" role="menuitem" aria-expanded={sessionsOpen} onClick={() => setSessionsOpen(!sessionsOpen)}>
            <Icon name="history" />
            <span class="grow">{t("A previous session as context")}</span>
            <Icon name={sessionsOpen ? "chevronDown" : "chevronRight"} size={14} stroke={2} />
          </button>
          {sessionsOpen && (
            <div class="menu-sub enter">
              {finished === null &&
                [70, 54].map((w, i) => (
                  <div class="menu-item col" key={i} aria-hidden="true">
                    <Skel w={`${w}%`} h={13} />
                    <Skel w="40%" h={10} />
                  </div>
                ))}
              {finished?.length === 0 && <div class="menu-note">{t("No finished sessions with a report yet.")}</div>}
              {finished?.map((s) => {
                const on = previous?.some((p) => p.id === s.id) ?? false;
                return (
                  <button type="button" key={s.id} class={`menu-item col${on ? " on" : ""}`} role="menuitemcheckbox" aria-checked={on} onClick={() => onPrevious({ id: s.id, question: s.question, ...(s.title ? { title: s.title } : {}) })} title={s.question}>
                    <span class="one-line">{chatTitle(s)}</span>
                    <span class="hint">{new Date(s.startedAt).toLocaleDateString(locale(), { day: "numeric", month: "long" })} · {t("the report goes to the participants")}</span>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
      {onRepeat && (
        <>
          <div class="menu-sep" />
          <button type="button" class="menu-item" role="menuitem" onClick={onRepeat}>
            <Icon name="repeat" />
            <span class="grow">{t("Repeat on a schedule…")}</span>
          </button>
          <div class="menu-sep" />
        </>
      )}
      <div class="menu-note">{t("You can simply drag files onto the input field.")}</div>
      <input ref={filesInput} type="file" multiple hidden onChange={fromInput} />
      <input ref={folderInput} type="file" hidden onChange={fromInput} {...{ webkitdirectory: true }} />
    </div>
  );
}
