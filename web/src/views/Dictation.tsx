import type { ComponentChildren, RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { createPortal } from "preact/compat";
import { host } from "../host";
import { t } from "../i18n";
import { dictation, isSearch, useDictation, type DictationNote, type DictationState } from "../voice/dictation";
import { HOLD_KEYS, HoldKey } from "../voice/hold";
import { useVoiceStatus, voiceKey, voiceStatus } from "../voice/status";
import { Icon } from "./icons";
import { openSettings } from "./SidebarSettings";

/** A field marked data-voice ("text" or "search") takes dictation; data-voice-box is what is drawn around it. */
const boxOf = (field: HTMLElement): HTMLElement => field.closest<HTMLElement>("[data-voice-box]") ?? field;
const fieldAt = (el: Element | null): HTMLElement | null => el?.closest<HTMLElement>("[data-voice]:not([readonly], :disabled)") ?? null;

const active = (s: DictationState) => s.phase !== "idle";

const Dots = () => (
  <span class="dots" style="--c:currentColor" aria-hidden="true">
    <i />
    <i />
    <i />
  </span>
);

/** Longer than a double click: a click or Enter that was meant to end the dictation must not send the text. */
const SETTLE_MS = 700;

/** Where the microphone of a composer stands: in place of the send button while there is nothing to send. */
export function useComposerVoice(form: RefObject<HTMLElement>, empty: boolean) {
  const on = !!useVoiceStatus();
  const field = useDictation((s) => (active(s) ? s.field : null));
  const dictating = on && !!field && !!form.current?.contains(field);
  // With no key to hold, a field with text needs a button of its own; it stays put while it records.
  const aside = useRef(false);
  if (!dictating) aside.current = on && !empty && !voiceKey();
  const round = on && !aside.current && (empty || dictating);
  const was = useRef({ on, round, dictating });
  const ended = useRef(-Infinity);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = { on, round, dictating };
    if (before.dictating && !dictating) ended.current = performance.now();
    // The focused button has just been replaced by the other one.
    if (before.on && on && before.round !== round && document.activeElement === document.body) form.current?.querySelector<HTMLElement>("[data-voice]")?.focus({ preventScroll: true });
  }, [on, round, dictating]);
  const mustWait = () => {
    const s = dictation.state;
    return was.current.dictating || (active(s) && !!s.field && !!form.current?.contains(s.field)) || performance.now() - ended.current < SETTLE_MS;
  };
  return { round, aside: aside.current, dictating, mustWait };
}

export function MicButton({ side, round, disabled }: { side?: boolean; round?: boolean; disabled?: boolean }) {
  const status = useVoiceStatus();
  const button = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLElement | null>(null);
  const look = useDictation((s) => (!s.field || s.field !== field.current ? "idle" : s.note === "denied" ? "denied" : s.phase));
  const shown = !!status;
  useLayoutEffect(() => {
    field.current = button.current?.closest("[data-voice-box]")?.querySelector<HTMLElement>("[data-voice]") ?? null;
  });
  useLayoutEffect(
    () => () => {
      const el = field.current;
      // A composer swaps its microphone for the send button; only a field that is gone ends the dictation.
      queueMicrotask(() => el?.isConnected || dictation.leave(el));
    },
    [],
  );
  if (!shown) return null;
  const key = voiceKey();
  const on = look === "recording";
  const label = on ? t("Finish dictation") : look === "recognizing" ? t("Recognizing…") : t("Dictate");
  return (
    <button
      ref={button}
      type="button"
      class={`${side ? "side-icon" : round ? "send-btn" : "icon-btn"} mic-btn${on ? " on" : ""}${look === "denied" ? " off" : ""}`}
      aria-label={label}
      title={look === "idle" && key && status.active ? t("Dictate: click, or hold right {key} in the field", { key: HOLD_KEYS[key] }) : label}
      disabled={disabled || look === "recognizing"}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        if (dictation.state.phase === "starting") return dictation.cancel();
        if (dictation.state.phase === "recording") return void dictation.stop();
        if (field.current) void dictation.start(field.current);
      }}
    >
      {look === "recognizing" ? <Dots /> : <Icon name={look === "denied" ? "microphoneOff" : "microphone"} stroke={2} />}
    </button>
  );
}

export function VoiceField({ above, children }: { above?: boolean; children: ComponentChildren }) {
  const on = !!useVoiceStatus();
  return (
    <span class={`voice-field${on ? " on" : ""}`} data-voice-box={above ? "above" : ""}>
      {children}
      <MicButton side />
    </span>
  );
}

export function DictationLayer() {
  useVoiceStatus();
  const state = useDictation((s) => s);
  const float = useRef<HTMLDivElement>(null);
  const { field, note } = state;

  useEffect(() => {
    if (!host.voice) return;
    const hold = new HoldKey(voiceKey, {
      start: () => {
        const el = fieldAt(document.activeElement);
        if (!el || !canTry() || active(dictation.state)) return false;
        void dictation.start(el, true);
        return true;
      },
      release: () => void dictation.stop(),
      cancel: () => dictation.cancel(),
    });
    const lost = () => {
      hold.release();
      void dictation.stop();
    };
    const away = new AbortController();
    const o = { capture: true, signal: away.signal };
    window.addEventListener("keydown", (e) => hold.down(e), o);
    window.addEventListener("keyup", (e) => hold.up(e), o);
    window.addEventListener("pointermove", (e) => hold.pointer(e, false), o);
    window.addEventListener("pointerdown", (e) => hold.pointer(e, true), o);
    window.addEventListener("blur", (e) => e.target === window && lost(), o);
    document.addEventListener("visibilitychange", () => document.hidden && lost(), o);
    return () => away.abort();
  }, []);

  useLayoutEffect(() => {
    if (!field) return;
    const box = boxOf(field);
    box.toggleAttribute("data-dictating", state.phase === "recording");
    return () => box.removeAttribute("data-dictating");
  }, [field, state.phase]);

  useLayoutEffect(() => {
    const el = float.current;
    if (!el || !field) return;
    if (!el.matches(":popover-open")) el.showPopover();
    const place = () => {
      const box = boxOf(field);
      const r = box.getBoundingClientRect();
      const { offsetWidth: w, offsetHeight: h } = el;
      const below = r.bottom + 10;
      const above = r.top - 10 - h;
      const fits = below + h <= innerHeight - 8 && box.dataset.voiceBox !== "above";
      const top = fits ? below : above >= 8 ? above : innerHeight - 8 - h;
      el.style.top = `${top}px`;
      el.style.left = `${Math.max(8, Math.min(r.left + (r.width - w) / 2, innerWidth - 8 - w))}px`;
    };
    place();
    addEventListener("scroll", place, true);
    addEventListener("resize", place);
    return () => {
      removeEventListener("scroll", place, true);
      removeEventListener("resize", place);
    };
  });

  useEffect(() => {
    if (!note) return;
    const away = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key === "Tab") return;
      if (!float.current?.contains(e.target as Node)) dictation.dismiss();
    };
    addEventListener("pointerdown", away, true);
    addEventListener("keydown", away, true);
    const timer = note === "off" || note === "denied" ? undefined : setTimeout(() => dictation.dismiss(), 4000);
    return () => {
      removeEventListener("pointerdown", away, true);
      removeEventListener("keydown", away, true);
      clearTimeout(timer);
    };
  }, [note, field]);

  if (!field || (!note && !active(state))) return null;
  const seconds = Math.max(0, Math.floor((Date.now() - state.since) / 1000));
  const key = voiceKey();
  const bad = note === "denied" || note === "failed" || note === "no-microphone";
  return createPortal(
    <div ref={float} popover="manual" class={`voice-float${note ? " note" : ""}${bad ? " bad" : ""}`}>
      {state.phase === "recording" && <i class="voice-rec" aria-hidden="true" />}
      {(state.phase === "starting" || state.phase === "recognizing") && <Dots />}
      <span role="status">{note ? noteText(note, field) : state.phase === "starting" ? t("Preparing the microphone…") : state.phase === "recording" ? t("Listening") : t("Recognizing…")}</span>
      {state.phase === "recording" && (
        <>
          <span class="voice-level" aria-hidden="true">
            {[0.55, 0.9, 0.7, 1, 0.5].map((k, i) => (
              <i key={i} style={{ height: `${4 + 16 * k * state.level}px`, "--loud": 0.3 + 0.7 * state.level }} />
            ))}
          </span>
          <span class="voice-time" aria-hidden="true">
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
          </span>
          <span class="voice-key" aria-hidden="true">
            {state.held && key ? t("Let go of {key}", { key: HOLD_KEYS[key] }) : t("Esc cancels")}
          </span>
        </>
      )}
      {note === "denied" && (
        <button type="button" class="btn ghost small" onClick={() => (void host.voice?.openMicrophoneSettings(), dictation.dismiss())}>
          {t("Open System Settings")}
        </button>
      )}
      {note === "off" && (
        <button type="button" class="btn small" onClick={() => (openSettings("voice"), dictation.dismiss())}>
          {downloading() ? t("Show the download") : t("Choose a model")}
        </button>
      )}
    </div>,
    field.closest('[aria-modal="true"]') ?? document.body,
  );
}

/** Whisper's owner holds the key as before: they must learn why nothing is heard. */
const canTry = () => !!voiceStatus()?.active || !!voiceStatus()?.retired;

const downloading = () => !!voiceStatus()?.models.some((m) => m.state === "downloading" || m.state === "preparing");

function noteText(note: DictationNote, field: HTMLElement): string {
  const key = voiceKey();
  switch (note) {
    case "inserted":
      return !isSearch(field) && field.closest(".composer") ? t("Check the text before you send it") : t("Text inserted");
    case "off":
      if (downloading()) return t("The speech model is not ready yet.");
      return voiceStatus()?.retired ? t("TinyASR has replaced Whisper. Download it to go on dictating.") : t("To dictate, first choose and download a speech model.");
    case "busy":
      return t("Dictation is already on in another window.");
    case "denied":
      return t("No access to the microphone. Allow it for Consilium in System Settings.");
    case "allowed":
      return key ? t("The microphone is allowed. Hold right {key} again and speak.", { key: HOLD_KEYS[key] }) : t("The microphone is allowed. Click the button again and speak.");
    case "no-microphone":
      return t("No microphone found.");
    case "nothing-heard":
      return t("Nothing heard. Try again a little louder.");
    case "failed":
      return t("Could not recognize the speech. Try again.");
  }
}
