const COPIED = ["font", "letterSpacing", "wordSpacing", "lineHeight", "textAlign", "textIndent", "textTransform", "tabSize", "color", "paddingTop", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"] as const;

/**
 * Text that is not in the field yet, drawn over it in its place. The field keeps its value, so nothing
 * tentative is sent, saved or undone.
 */
export class Tentative {
  private copy: HTMLElement | null = null;
  private minHeight = "";

  /** `fill` puts what the field holds into its empty copy and returns the tentative part. */
  constructor(private readonly field: HTMLElement, private readonly fill: (copy: HTMLElement) => HTMLElement) {}

  draw(): void {
    const { field } = this;
    if (!field.parentElement) return this.clear();
    if (!this.copy) {
      this.minHeight = field.style.minHeight;
      this.copy = document.createElement("div");
      this.copy.setAttribute("aria-hidden", "true");
      field.parentElement.append(this.copy);
      field.toggleAttribute("data-tentative", true);
    }
    const { copy } = this;
    const scrolled = field.scrollTop;
    const look = getComputedStyle(field);
    const line = field instanceof HTMLInputElement;
    copy.className = `voice-tentative${line ? " line" : ""}`;
    copy.removeAttribute("style");
    for (const name of COPIED) copy.style[name] = look[name];
    copy.style.paddingRight = `${parseFloat(look.paddingRight) + field.offsetWidth - field.clientWidth - parseFloat(look.borderLeftWidth) - parseFloat(look.borderRightWidth)}px`;
    copy.style.width = `${field.offsetWidth}px`;
    copy.replaceChildren();
    const part = this.fill(copy);
    part.classList.add("voice-tentative-text");
    if (look.maxHeight !== "none") {
      field.style.minHeight = this.minHeight;
      const most = parseFloat(look.maxHeight);
      field.style.minHeight = `${Math.min(most, Math.max(copy.offsetHeight, field.offsetHeight))}px`;
    }
    copy.style.height = `${field.offsetHeight}px`;
    if (line) copy.style.lineHeight = `${field.clientHeight - parseFloat(look.paddingTop) - parseFloat(look.paddingBottom)}px`;
    copy.style.left = `${field.offsetLeft}px`;
    copy.style.top = `${field.offsetTop}px`;
    copy.scrollTop = scrolled;
    const box = copy.getBoundingClientRect();
    const end = document.createRange();
    end.selectNodeContents(part);
    const last = [...end.getClientRects()].at(-1);
    if (!last) return;
    copy.scrollTop += Math.max(0, last.bottom + 6 - box.bottom) || Math.min(0, last.top - 6 - box.top);
    copy.scrollLeft += Math.max(0, last.right + parseFloat(copy.style.paddingRight) - box.right);
  }

  clear(): void {
    if (!this.copy) return;
    this.copy.remove();
    this.copy = null;
    this.field.removeAttribute("data-tentative");
    this.field.style.minHeight = this.minHeight;
  }
}
