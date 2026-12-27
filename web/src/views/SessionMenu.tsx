import { createPortal } from "preact/compat";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { api } from "../api";
import { defaultSchedule } from "../schedule";
import { href, navigate } from "../router";
import { ScheduleForm } from "./ScheduleForm";
import { host, type NativeMenuItem } from "../host";
import { download, nativeMenus, popup } from "../nativeMenu";
import { chatTitle } from "../model";
import { SpaceBadge } from "../spaces";
import { isLive, type SessionSummary, type Space } from "../types";
import { Icon } from "./icons";
import { t } from "../i18n";

export type SessionAction = "rename" | "followUp";

/**
 * The session's context menu in the sidebar: opened by its "⋯" button or a right click, at that
 * point, above everything: it lives in <body>, since the sidebar scrolls and clips what is inside it.
 * "Move to space" and "Delete" swap the menu's own content instead of opening a submenu.
 * In the desktop app the actions are a macOS menu; only the schedule and the confirmation open here.
 */
export function SessionMenu({
  session: s,
  at,
  spaces,
  devTools,
  onClose,
  onChanged,
  onAction,
}: {
  session: SessionSummary;
  at: { x: number; y: number };
  spaces: Space[];
  devTools?: boolean;
  onClose: () => void;
  /** The list changed: a pin, a move or a delete. `removed` is the deleted session's id. */
  onChanged: (removed?: string) => void;
  onAction: (a: SessionAction) => void;
}) {
  const [view, setView] = useState<"main" | "move" | "repeat" | "delete">("main");
  const [schedule, setSchedule] = useState(() => defaultSchedule());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);
  const live = isLive(s.status);
  const title = chatTitle(s, 40);

  const back = () => (view === "main" || nativeMenus ? onClose() : setView("main"));

  // Keep the whole menu inside the window, whichever view it shows.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      x: Math.max(8, Math.min(at.x, innerWidth - r.width - 8)),
      y: Math.max(8, Math.min(at.y, innerHeight - r.height - 8)),
    });
  }, [at.x, at.y, view]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => ref.current && !ref.current.contains(e.target as Node) && !(e.target as Element).closest?.('[aria-haspopup="menu"][aria-expanded="true"]') && onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      back();
    };
    const onScroll = (e: Event) => ref.current && !ref.current.contains(e.target as Node) && onClose();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    document.addEventListener("scroll", onScroll, true);
    addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("scroll", onScroll, true);
      removeEventListener("resize", onClose);
    };
  }, [view, onClose]);

  // Keyboard: the first item takes focus, arrows walk the items.
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>(".menu-item:not(:disabled)")?.focus({ preventScroll: true });
  }, [view]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...(ref.current?.querySelectorAll<HTMLElement>(".menu-item:not(:disabled)") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus({ preventScroll: true });
  };

  const run = async (work: () => Promise<unknown>, removed?: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      onChanged(removed);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const here = spaces.find((x) => x.id === s.space) ?? null;
  const reveal = () => run(() => host.revealSession!(s.id).then((ok) => ok || Promise.reject(new Error(t("The session folder was not found")))));

  useEffect(() => {
    if (!nativeMenus) return;
    const wait = live ? t("You can pin, rename or move it when the consilium finishes.") : undefined;
    const items: NativeMenuItem[] = [
      { id: "pin", label: s.pinned ? t("Unpin") : t("Pin to top"), enabled: !live, hint: wait },
      { id: "rename", label: t("Rename"), enabled: !live, hint: wait },
      {
        label: t("Move to space"),
        enabled: !live,
        hint: wait,
        submenu: [...spaces, null].map((sp) => ({ id: `move:${sp?.id ?? ""}`, label: sp ? sp.name : t("No space"), checked: (sp?.id ?? null) === (here?.id ?? null) })),
      },
      { type: "separator" },
      ...(s.hasReport ? [{ id: "followUp", label: t("New question with this report") }] : []),
      ...(s.series ? [{ id: "series", label: t("Open the series") }] : s.hasReport ? [{ id: "repeat", label: t("Repeat on a schedule…") }] : []),
      ...(s.hasReport ? [{ id: "download", label: t("Download the report (.md)") }] : []),
      ...(host.revealSession ? [{ id: "reveal", label: t("Show in Finder") }] : []),
      ...(s.status === "running" ? [{ id: "stop", label: t("Stop with a summary"), hint: t("the moderator summarizes what was said") }] : []),
      { type: "separator" },
      { id: "delete", label: t("Delete…"), enabled: !live },
    ];
    void popup(items, at).then((id) => {
      if (id === "pin") return run(() => api.updateSession(s.id, { pinned: !s.pinned }));
      if (id === "repeat" || id === "delete") return setView(id);
      if (id === "reveal") return reveal();
      if (id === "stop") return run(() => api.stop(s.id, "summarize"));
      if (id?.startsWith("move:") && id.slice(5) !== (here?.id ?? "")) return run(() => api.updateSession(s.id, { space: id.slice(5) || null }));
      if (id === "download") download(api.reportUrl(s.id));
      onClose();
      if (id === "rename" || id === "followUp") onAction(id);
      if (id === "series") navigate(href({ page: "series", id: s.series!.id }));
    });
  }, []);
  if (nativeMenus && view === "main" && !error) return null;

  return createPortal(
    <div ref={ref} class={`menu session-menu${view === "repeat" ? " wide" : ""}`} role="menu" aria-label={t("Session actions: “{title}”", { title })} style={`left:${pos.x}px;top:${pos.y}px`} onKeyDown={onKeyDown}>
      {view === "main" && !nativeMenus && (
        <>
          <div class="menu-label one-line" title={s.question}>
            {title}
          </div>
          <button type="button" class="menu-item" role="menuitem" disabled={live || busy} onClick={() => run(() => api.updateSession(s.id, { pinned: !s.pinned }))}>
            <Icon name="pin" size={17} />
            <span class="grow">{s.pinned ? t("Unpin") : t("Pin to top")}</span>
          </button>
          <button type="button" class="menu-item" role="menuitem" disabled={live || busy} onClick={() => (onClose(), onAction("rename"))}>
            <Icon name="edit" size={17} />
            <span class="grow">{t("Rename")}</span>
          </button>
          <button type="button" class="menu-item" role="menuitem" aria-haspopup="menu" disabled={live || busy} onClick={() => setView("move")}>
            <Icon name="move" size={17} />
            <span class="grow col-text">
              <span>{t("Move to space")}</span>
              <span class="hint one-line">{t("now: {name}", { name: here ? here.name : t("no space") })}</span>
            </span>
            <Icon name="chevronRight" size={15} />
          </button>
          {live && <div class="menu-note">{t("You can pin, rename or move it when the consilium finishes.")}</div>}
          <div class="menu-sep" />
          {s.hasReport && (
            <button type="button" class="menu-item" role="menuitem" onClick={() => (onClose(), onAction("followUp"))}>
              <Icon name="followUp" size={17} />
              <span class="grow col-text">
                <span>{t("New question with this report")}</span>
                <span class="hint">{t("the report goes to the agents as context")}</span>
              </span>
            </button>
          )}
          {s.series ? (
            <a class="menu-item" role="menuitem" href={href({ page: "series", id: s.series.id })} onClick={(e) => (e.preventDefault(), onClose(), navigate(href({ page: "series", id: s.series!.id })))}>
              <Icon name="repeat" size={17} />
              <span class="grow">{t("Open the series")}</span>
            </a>
          ) : (
            s.hasReport && (
              <button type="button" class="menu-item" role="menuitem" aria-haspopup="dialog" disabled={busy} onClick={() => setView("repeat")}>
                <Icon name="repeat" size={17} />
                <span class="grow col-text">
                  <span>{t("Repeat on a schedule…")}</span>
                  <span class="hint">{t("this report becomes the first in the series")}</span>
                </span>
              </button>
            )
          )}
          {s.hasReport && (
            <a class="menu-item" role="menuitem" href={api.reportUrl(s.id)} download onClick={onClose}>
              <Icon name="download" size={17} />
              <span class="grow">{t("Download the report (.md)")}</span>
            </a>
          )}
          {host.revealSession && (
            <button type="button" class="menu-item" role="menuitem" onClick={reveal}>
              <Icon name="folder" size={17} />
              <span class="grow">{t("Show in Finder")}</span>
            </button>
          )}
          {s.status === "running" && (
            <button type="button" class="menu-item" role="menuitem" disabled={busy} onClick={() => run(() => api.stop(s.id, "summarize"))}>
              <Icon name="stop" size={17} />
              <span class="grow col-text">
                <span>{t("Stop with a summary")}</span>
                <span class="hint">{t("the moderator summarizes what was said")}</span>
              </span>
            </button>
          )}
          <div class="menu-sep" />
          <button type="button" class="menu-item danger" role="menuitem" disabled={live || busy} onClick={() => setView("delete")}>
            <Icon name="trash" size={17} />
            <span class="grow">{t("Delete…")}</span>
          </button>
        </>
      )}
      {view === "move" && (
        <>
          <button type="button" class="menu-back" onClick={back}>
            <Icon name="chevronRight" size={14} />
            {t("Move to space")}
          </button>
          {[...spaces, null].map((sp) => {
            const on = (sp?.id ?? null) === (here?.id ?? null);
            return (
              <button
                key={sp?.id ?? "none"}
                type="button"
                class={`menu-item${on ? " on" : ""}`}
                role="menuitemradio"
                aria-checked={on}
                disabled={busy}
                onClick={() => (on ? setView("main") : run(() => api.updateSession(s.id, { space: sp?.id ?? null })))}
              >
                <SpaceBadge space={sp} spaces={spaces} size={24} />
                <span class="grow col-text">
                  <span class="one-line">{sp ? sp.name : t("No space")}</span>
                  <span class="hint one-line">{sp ? sp.path : t("in “Recent”")}</span>
                </span>
                {on && <span class="check">✓</span>}
              </button>
            );
          })}
          <div class="menu-note">{t("Moves only the chat in the sidebar: the session's report and context do not change.")}</div>
        </>
      )}
      {view === "repeat" && (
        <>
          <button type="button" class="menu-back" onClick={back}>
            <Icon name="chevronRight" size={14} />
            {t("Repeat on a schedule")}
          </button>
          <ScheduleForm value={schedule} onChange={setSchedule} last={new Date(s.startedAt)} note="report" devTools={devTools}>
            <button type="button" class="btn ghost small" disabled={busy} onClick={back}>
              {t("Cancel")}
            </button>
            <button type="button" class="btn small" disabled={busy} onClick={() => run(() => api.repeat(s.id, schedule).then((x) => navigate(href({ page: "series", id: x.id }))))}>
              {t("Repeat")}
            </button>
          </ScheduleForm>
        </>
      )}
      {view === "delete" && (
        <div class="menu-confirm">
          <b>{t("Delete “{title}”?", { title })}</b>
          <span class="muted">{host.revealSession ? t("The session folder with the report and transcript goes to the Trash, where it can be restored.") : t("The session folder with the report and transcript will be deleted for good.")}</span>
          <div class="menu-confirm-actions">
            <button type="button" class="btn ghost small" onClick={back} disabled={busy}>
              {t("Cancel")}
            </button>
            <button type="button" class="btn small danger" disabled={busy} onClick={() => run(() => api.deleteSession(s.id), s.id)}>
              {busy ? t("Deleting…") : t("Delete")}
            </button>
          </div>
        </div>
      )}
      {error && <div class="menu-note bad">{error}</div>}
    </div>,
    document.body,
  );
}
