import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import type { RefObject } from "preact";
import { spaceLetter } from "../spaces";
import type { Space } from "../types";
import { t } from "../i18n";

/** What the home screen can do with the input from outside. */
export interface MentionInputHandle {
  focus: () => void;
  /** Replaces the "@query" before the caret with the space's tag. */
  insert: (space: Space) => void;
}

const CHIP = "mention-chip";

/**
 * The question field: plain text plus @-tags of spaces. A tag is one element (it is removed as a
 * whole), and the text the rest of the app sees has it as "@name".
 */
export function MentionInput({
  handle,
  initial,
  placeholder,
  colorOf,
  onChange,
  onMention,
  onKeyDown,
  onSubmit,
  onChipClick,
}: {
  handle: RefObject<MentionInputHandle | null>;
  /** What the field starts with: `content` from an earlier onChange. */
  initial?: Node[];
  placeholder: string;
  colorOf: (space: Space) => string;
  /** The text, with each tag as "@name", the ids of the tagged spaces in order, and a copy of what the field holds. */
  onChange: (text: string, spaceIds: string[], content: Node[]) => void;
  /** The "@query" the caret is in, or null. */
  onMention: (query: string | null) => void;
  /** Return true when the key was used (the mention list). */
  onKeyDown: (e: KeyboardEvent) => boolean;
  onSubmit: () => void;
  /** A tag in the text was clicked: the id of its space. */
  onChipClick?: (spaceId: string) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const empty = useRef(true);

  const text = (): string => {
    const root = el.current;
    if (!root) return "";
    let out = "";
    // A tag always stands as its own word, even typed right against text or another tag.
    let afterChip = false;
    const add = (t: string) => {
      if (afterChip && t && !/^\s/.test(t)) out += " ";
      if (t) afterChip = false;
      out += t;
    };
    const walk = (n: Node) => {
      if (n.nodeType === Node.TEXT_NODE) add((n.textContent ?? "").replace(/\u00a0/g, " ").replace(/\u200b/g, ""));
      else if (n instanceof HTMLElement) {
        if (n.classList.contains(CHIP)) {
          if (out && !/\s$/.test(out)) out += " ";
          out += `@${n.dataset.name ?? ""}`;
          afterChip = true;
        }
        else if (n.tagName === "BR") add("\n");
        else {
          const block = n !== root && (n.tagName === "DIV" || n.tagName === "P");
          if (block && out && !out.endsWith("\n")) out += "\n";
          n.childNodes.forEach(walk);
        }
      }
    };
    walk(root);
    return out.replace(/\n$/, "");
  };

  /** "@query" right before the caret, in the text node the caret is in. */
  const query = (): { node: Text; from: number; to: number; query: string } | null => {
    const sel = getSelection();
    if (!sel || !sel.isCollapsed || !sel.anchorNode || sel.anchorNode.nodeType !== Node.TEXT_NODE || !el.current?.contains(sel.anchorNode)) return null;
    const node = sel.anchorNode as Text;
    const before = (node.textContent ?? "").slice(0, sel.anchorOffset);
    const m = /(^|[\s\u00a0\u200b])@([^\s\u00a0\u200b@]*)$/u.exec(before);
    if (!m) return null;
    return { node, from: sel.anchorOffset - m[2]!.length - 1, to: sel.anchorOffset, query: m[2]!.toLowerCase() };
  };

  /**
   * Every tag gets a text node on both sides (a zero-width space when there is nothing else), so the
   * caret can stand right before or after it: without one, typing at the start of the field before a
   * tag opened a new line.
   */
  const anchor = () => {
    el.current?.querySelectorAll<HTMLElement>(`.${CHIP}`).forEach((c) => {
      if (c.previousSibling?.nodeType !== Node.TEXT_NODE || c.previousSibling.textContent === "") c.before(document.createTextNode("\u200b"));
      if (c.nextSibling?.nodeType !== Node.TEXT_NODE || c.nextSibling.textContent === "") c.after(document.createTextNode("\u200b"));
    });
  };

  const sync = () => {
    const t = text();
    const isEmpty = t.trim() === "" && !el.current?.querySelector(`.${CHIP}`);
    if (isEmpty !== empty.current) {
      empty.current = isEmpty;
      el.current?.classList.toggle("empty", isEmpty);
    }
    // A browser leaves a lone <br> behind when everything is deleted: drop it so the placeholder shows.
    if (isEmpty && el.current && el.current.innerHTML !== "") el.current.innerHTML = "";
    anchor();
    const ids = [...(el.current?.querySelectorAll<HTMLElement>(`.${CHIP}`) ?? [])].map((c) => c.dataset.space ?? "").filter(Boolean);
    onChange(t, [...new Set(ids)], [...(el.current?.childNodes ?? [])].map((n) => n.cloneNode(true)));
    const q = query();
    onMention(q ? q.query : null);
  };

  useLayoutEffect(() => {
    if (!initial?.length || !el.current) return;
    el.current.append(...initial.map((n) => n.cloneNode(true)));
    el.current.classList.remove("empty");
    empty.current = false;
  }, []);

  useEffect(() => {
    handle.current = {
      focus: () => {
        const root = el.current;
        if (!root) return;
        root.focus();
        const r = document.createRange();
        r.selectNodeContents(root);
        r.collapse(false);
        const sel = getSelection();
        sel?.removeAllRanges();
        sel?.addRange(r);
      },
      insert: (space) => {
        const q = query();
        const root = el.current;
        if (!q || !root) return;
        const chip = document.createElement("span");
        chip.className = CHIP;
        chip.contentEditable = "false";
        chip.dataset.name = space.name;
        chip.dataset.space = space.id;
        const badge = document.createElement("span");
        badge.className = "mention-badge";
        badge.style.background = colorOf(space);
        badge.textContent = spaceLetter(space.name);
        chip.append(badge, document.createTextNode(space.name));
        // Split the text node: before "@", the tag, a space, the rest.
        const rest = q.node.splitText(q.from);
        rest.textContent = (rest.textContent ?? "").slice(q.to - q.from);
        const gap = document.createTextNode(/^[\s\u00a0]/.test(rest.textContent) ? "" : "\u00a0");
        q.node.after(chip, gap);
        const r = document.createRange();
        r.setStart(gap.textContent ? gap : rest, gap.textContent ? 1 : 0);
        r.collapse(true);
        const sel = getSelection();
        sel?.removeAllRanges();
        sel?.addRange(r);
        root.focus();
        sync();
      },
    };
  });

  return (
    <div
      id="q"
      data-voice="text"
      ref={el}
      class="q-input empty"
      contentEditable
      role="textbox"
      aria-multiline="true"
      aria-label={t("Question")}
      data-placeholder={placeholder}
      onInput={sync}
      onKeyUp={(e) => (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") && onMention(query()?.query ?? null)}
      onClick={(e) => {
        const chip = (e.target as HTMLElement).closest?.(`.${CHIP}`) as HTMLElement | null;
        if (chip?.dataset.space && onChipClick) {
          onMention(null);
          onChipClick(chip.dataset.space);
          return;
        }
        onMention(query()?.query ?? null);
      }}
      onBlur={() => setTimeout(() => onMention(null), 150)}
      onPaste={(e) => {
        // Text only: no pasted formatting or images inside the question.
        e.preventDefault();
        const t = e.clipboardData?.getData("text/plain") ?? "";
        document.execCommand("insertText", false, t);
      }}
      onDrop={(e) => {
        // Files dropped on the field go to the context, not into the text.
        if (e.dataTransfer?.files.length) e.preventDefault();
      }}
      onKeyDown={(e) => {
        if (onKeyDown(e)) return;
        // Step over the invisible anchors beside a tag, so one key press reaches the tag itself.
        if (!e.shiftKey && !e.isComposing && ["Backspace", "Delete", "ArrowLeft", "ArrowRight"].includes(e.key)) {
          const sel = getSelection();
          const node = sel?.anchorNode;
          if (sel?.isCollapsed && node?.nodeType === Node.TEXT_NODE) {
            const t = node.textContent ?? "";
            const back = e.key === "Backspace" || e.key === "ArrowLeft";
            const at = sel.anchorOffset;
            if (back ? t[at - 1] === "\u200b" : t[at] === "\u200b") sel.collapse(node, back ? at - 1 : at + 1);
          }
        }
        if (e.key === "Enter" && !e.isComposing) {
          e.preventDefault();
          if (e.shiftKey) {
            document.execCommand("insertLineBreak");
            return;
          }
          if (!e.repeat) onSubmit();
        }
      }}
    />
  );
}
