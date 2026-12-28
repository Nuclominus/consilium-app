type Field = HTMLInputElement | HTMLTextAreaElement;

const isField = (el: HTMLElement): el is Field => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;

export function spaced(text: string, before: string, after: string): string {
  const left = before.replace(/\u200b/g, "");
  const right = after.replace(/\u200b/g, "");
  const start = left && !/[\s\u00a0([{«“"'/]$/u.test(left) && !/^[,.!?;:…)]/.test(text) ? " " : "";
  const end = right && /^[\p{L}\p{N}«“"(]/u.test(right) ? " " : "";
  return `${start}${text}${end}`;
}

export function caretOf(el: HTMLElement): (text: string) => boolean {
  const insert = isField(el) ? inField(el) : inEditable(el);
  return (text) => {
    const now = document.activeElement;
    const done = insert(text);
    // The person has gone on to another field: leave them there.
    if (now instanceof HTMLElement && now !== el && (isField(now) || now.isContentEditable)) now.focus();
    return done;
  };
}

function inField(el: Field): (text: string) => boolean {
  let from = el.selectionStart ?? el.value.length;
  let to = el.selectionEnd ?? from;
  return (text) => {
    if (!el.isConnected || el.disabled || el.readOnly) return false;
    if (document.activeElement === el) {
      from = el.selectionStart ?? from;
      to = el.selectionEnd ?? to;
    } else {
      el.focus();
      el.setSelectionRange(from, to);
    }
    return typeIn(spaced(text, el.value.slice(0, from), el.value.slice(to)));
  };
}

function inEditable(el: HTMLElement): (text: string) => boolean {
  const current = () => {
    const sel = getSelection();
    return sel?.rangeCount && el.contains(sel.getRangeAt(0).commonAncestorContainer) ? sel.getRangeAt(0).cloneRange() : null;
  };
  const remembered = current();
  return (text) => {
    if (!el.isConnected) return false;
    let at = current() ?? (remembered && el.contains(remembered.commonAncestorContainer) ? remembered : null);
    if (!at) {
      at = document.createRange();
      at.selectNodeContents(el);
      at.collapse(false);
    }
    const before = document.createRange();
    before.selectNodeContents(el);
    before.setEnd(at.startContainer, at.startOffset);
    const after = document.createRange();
    after.selectNodeContents(el);
    after.setStart(at.endContainer, at.endOffset);
    const full = spaced(text, before.toString(), after.toString());
    el.focus();
    const sel = getSelection();
    sel?.removeAllRanges();
    sel?.addRange(at);
    return typeIn(full);
  };
}

// Goes in as typing does, so undo and the field's own handlers work.
const typeIn = (text: string): boolean => document.execCommand("insertText", false, text);
