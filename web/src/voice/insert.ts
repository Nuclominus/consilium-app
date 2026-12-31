import { Tentative } from "./tentative.js";

type Field = HTMLInputElement | HTMLTextAreaElement;

const isField = (el: HTMLElement): el is Field => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;

export function spaced(text: string, before: string, after: string): string {
  const left = before.replace(/\u200b/g, "");
  const right = after.replace(/\u200b/g, "");
  const start = left && !/[\s\u00a0([{«“"'/]$/u.test(left) && !/^[,.!?;:…)]/.test(text) ? " " : "";
  const end = right && /^[\p{L}\p{N}«“"(]/u.test(right) ? " " : "";
  return `${start}${text}${end}`;
}

/** The place in a field where dictated text goes: it follows the caret while the field has the focus. */
export interface Caret {
  /** Draws text that may still change. The field itself stays as it is. */
  show: (text: string) => void;
  clear: () => void;
  insert: (text: string) => boolean;
}

export function caretOf(el: HTMLElement): Caret {
  const place = isField(el) ? inField(el) : inEditable(el);
  let shown = "";
  const tentative = new Tentative(el, (copy) => place.fill(copy, shown));
  const redraw = () => tentative.draw();
  const clear = () => {
    shown = "";
    tentative.clear();
    document.removeEventListener("selectionchange", redraw);
    el.removeEventListener("input", redraw);
    removeEventListener("resize", redraw);
  };
  return {
    clear,
    show: (text) => {
      if (!text) return clear();
      if (!shown) {
        document.addEventListener("selectionchange", redraw);
        el.addEventListener("input", redraw);
        addEventListener("resize", redraw);
      }
      shown = text;
      tentative.draw();
    },
    insert: (text) => {
      clear();
      const now = document.activeElement;
      const done = place.insert(text);
      // The person has gone on to another field: leave them there.
      if (now instanceof HTMLElement && now !== el && (isField(now) || now.isContentEditable)) now.focus();
      return done;
    },
  };
}

interface Place {
  insert: (text: string) => boolean;
  fill: (copy: HTMLElement, text: string) => HTMLElement;
}

const piece = (text: string): HTMLElement => {
  const span = document.createElement("span");
  span.textContent = text;
  return span;
};

function inField(el: Field): Place {
  let from = el.selectionStart ?? el.value.length;
  let to = el.selectionEnd ?? from;
  const follow = () => {
    if (document.activeElement !== el) return;
    from = el.selectionStart ?? from;
    to = el.selectionEnd ?? to;
  };
  const full = (text: string) => spaced(text, el.value.slice(0, from), el.value.slice(to));
  return {
    insert: (text) => {
      if (!el.isConnected || el.disabled || el.readOnly) return false;
      follow();
      if (document.activeElement !== el) {
        el.focus();
        el.setSelectionRange(from, to);
      }
      return typeIn(full(text));
    },
    fill: (copy, text) => {
      follow();
      const part = piece(full(text));
      copy.append(el.value.slice(0, from), part, el.value.slice(to));
      return part;
    },
  };
}

function inEditable(el: HTMLElement): Place {
  const current = () => {
    const sel = getSelection();
    return sel?.rangeCount && el.contains(sel.getRangeAt(0).commonAncestorContainer) ? sel.getRangeAt(0).cloneRange() : null;
  };
  const remembered = current();
  const at = (): Range => {
    const range = current() ?? (remembered && el.contains(remembered.commonAncestorContainer) ? remembered : null);
    if (range) return range;
    const end = document.createRange();
    end.selectNodeContents(el);
    end.collapse(false);
    return end;
  };
  const full = (text: string, range: Range) => {
    const before = document.createRange();
    before.selectNodeContents(el);
    before.setEnd(range.startContainer, range.startOffset);
    const after = document.createRange();
    after.selectNodeContents(el);
    after.setStart(range.endContainer, range.endOffset);
    return spaced(text, before.toString(), after.toString());
  };
  return {
    insert: (text) => {
      if (!el.isConnected) return false;
      const range = at();
      const typed = full(text, range);
      el.focus();
      const sel = getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      return typeIn(typed);
    },
    fill: (copy, text) => {
      const range = at();
      const part = piece(full(text, range));
      copy.append(...[...el.childNodes].map((n) => n.cloneNode(true)));
      const same = document.createRange();
      same.setStart(twin(range.startContainer, el, copy), range.startOffset);
      same.setEnd(twin(range.endContainer, el, copy), range.endOffset);
      same.deleteContents();
      same.insertNode(part);
      return part;
    },
  };
}

/** The node of `copy` that stands where `node` stands in `root`. */
function twin(node: Node, root: Node, copy: Node): Node {
  if (node === root) return copy;
  const parent = node.parentNode!;
  return twin(parent, root, copy).childNodes[[...parent.childNodes].indexOf(node as ChildNode)]!;
}

// Goes in as typing does, so undo and the field's own handlers work.
const typeIn = (text: string): boolean => document.execCommand("insertText", false, text);
