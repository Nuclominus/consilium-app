import { useState } from "preact/hooks";
import { host, type VoiceModelStatus, type VoiceStatus, type VoiceTerm } from "../host";
import { t } from "../i18n";
import { HOLD_KEYS, type HoldKeyCode } from "../voice/hold";
import { setVoiceKey, voiceKey } from "../voice/status";
import { Dropdown } from "./Dropdown";
import { Icon } from "./icons";

const NAMES = { parakeet: "Parakeet UK", tinyasr: "TinyASR" };
const mb = (bytes: number) => Math.round(bytes / 1e6);

const about = (m: VoiceModelStatus): string => {
  if (m.id === "tinyasr") return t("Small and light, runs on every supported Mac. Gets English terms wrong more often.");
  if (m.state === "unavailable") return t("Fast, made for Ukrainian and English.");
  return t("Recommended: fast, made for Ukrainian and English.");
};

function note(m: VoiceModelStatus): string {
  const size = t("{n} MB", { n: mb(m.size) });
  switch (m.state) {
    case "none":
      return t("Not downloaded, {size}", { size });
    case "unavailable":
      return m.reason === "macos" ? t("Needs macOS 14 or later.") : t("Needs a Mac with an Apple chip.");
    case "downloading":
      return t("Downloaded {n} of {total} MB", { n: mb(m.bytes ?? 0), total: mb(m.size) });
    case "preparing":
      return t("Preparing for this Mac. This happens once and takes up to a minute.");
    case "ready":
      return t("Downloaded, {size}", { size });
    case "failed":
      switch (m.reason) {
        case "network":
          return t("The download stopped: no connection. What is downloaded is kept.");
        case "space":
          return t("Not enough disk space.");
        case "damaged":
          return t("The downloaded file is damaged.");
        case "start":
          return t("The model did not start on this Mac.");
        default:
          return t("The model could not be saved to disk.");
      }
  }
}

export function VoiceSettings({ status }: { status: VoiceStatus }) {
  const voice = host.voice!;
  return (
    <>
      <p class="hint">{t("Optional. To dictate, download one of the models. Speech is recognized on this Mac, and the recording is not sent anywhere.")}</p>
      {status.retired && <Replaced status={status} bytes={status.retired.bytes} />}
      <div class="set-card" role="radiogroup" aria-label={t("Speech model")}>
        {status.models.map((m) => (
          <div class="set-row voice-model" key={m.id}>
            <input type="radio" name="voice-model" id={`voice-${m.id}`} checked={status.active === m.id} disabled={m.state !== "ready"} onChange={() => void voice.choose(m.id)} />
            <label class="col-text" for={`voice-${m.id}`}>
              <span>{NAMES[m.id]}</span>
              <span class="hint">{about(m)}</span>
              <span class={`hint${m.state === "failed" ? " bad" : ""}`} role={m.state === "failed" ? "alert" : undefined}>
                {note(m)}
              </span>
              {m.state === "downloading" && (
                <span class="meter" role="progressbar" aria-label={NAMES[m.id]} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor((100 * (m.bytes ?? 0)) / m.size)}>
                  <div style={`width:${(100 * (m.bytes ?? 0)) / m.size}%`} />
                </span>
              )}
              {m.state === "preparing" && <span class="meter unknown" />}
            </label>
            <Action model={m} />
          </div>
        ))}
      </div>
      <div class="set-card">
        <div class="set-row">
          <span class="col-text">
            <span>{t("Hold to talk")}</span>
            <span class="hint">{t("Hold the key while the caret is in a field, speak and let go. Esc cancels. The microphone button in the field works too.")}</span>
          </span>
          <Dropdown
            label={t("Hold to talk")}
            value={voiceKey() ?? ""}
            groups={[{ options: [...(Object.keys(HOLD_KEYS) as HoldKeyCode[]).map((k) => ({ value: k as string, label: t("Right {key}", { key: HOLD_KEYS[k] }) })), { value: "", label: t("Only the button") }] }]}
            onChange={(k) => setVoiceKey((k || null) as HoldKeyCode | null)}
          />
        </div>
      </div>
      <OwnTerms terms={status.terms} />
      <p class="hint">
        {t("Parakeet UK: Yuri Ihnatov, based on NVIDIA Parakeet TDT 0.6B v3, license")}{" "}
        <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">
          CC BY 4.0
        </a>{" "}
        (
        <a href="https://huggingface.co/ihnatov-yuri/parakeet-tdt-0.6b-v3-uk" target="_blank" rel="noreferrer">
          {t("source")}
        </a>
        ).{" "}
        {t("TinyASR: Telegram, the model and the program that runs it, license")}{" "}
        <a href="https://www.gnu.org/licenses/gpl-3.0.html" target="_blank" rel="noreferrer">
          GPL-3.0
        </a>{" "}
        (
        <a href="https://huggingface.co/TelegramMessenger/TinyASR" target="_blank" rel="noreferrer">
          {t("source")}
        </a>
        ,{" "}
        <a href="https://github.com/Nuclominus/consilium-app/tree/develop/native/tinyasr" target="_blank" rel="noreferrer">
          {t("source code")}
        </a>
        ).
      </p>
    </>
  );
}

function Replaced({ status, bytes }: { status: VoiceStatus; bytes: number }) {
  const voice = host.voice!;
  const next = status.models.find((m) => m.id === "tinyasr")!;
  return (
    <div class="set-card">
      <div class="set-row voice-replaced" role="note">
        <span class="col-text">
          <span>{t("TinyASR has replaced Whisper")}</span>
          <span class="hint">
            {status.active
              ? t("Whisper no longer works in Consilium, and {model} is on now. Your terms and settings are kept.", { model: NAMES[status.active] })
              : t("Whisper no longer works in Consilium, so dictation is off until you download another model. Your terms and settings are kept.")}
          </span>
        </span>
        {!status.active && next.state === "none" && (
          <button type="button" class="btn" onClick={() => void voice.download("tinyasr")}>
            {t("Download TinyASR, {n} MB", { n: mb(next.size) })}
          </button>
        )}
        <button type="button" class="btn ghost" onClick={() => void voice.removeRetired()}>
          {t("Delete the Whisper file, {n} MB", { n: Math.max(1, mb(bytes)) })}
        </button>
      </div>
    </div>
  );
}

function OwnTerms({ terms }: { terms: VoiceTerm[] }) {
  const [term, setTerm] = useState("");
  const [heard, setHeard] = useState("");
  const save = (next: VoiceTerm[]) => void host.voice!.setTerms(next);
  const add = (e: Event) => {
    e.preventDefault();
    const written = term.trim();
    if (!written) return;
    save([...terms.filter((x) => x.term.toLowerCase() !== written.toLowerCase()), { term: written, heard: heard.trim() }]);
    setTerm("");
    setHeard("");
    (e.currentTarget as HTMLFormElement).querySelector("input")?.focus();
  };
  return (
    <>
      <h2>{t("Your terms")}</h2>
      <p class="hint">{t("Names and words that are recognized badly. If a term still comes out wrong, add what appears instead of it, separated by commas. Common development terms are already known.")}</p>
      <div class="set-card voice-terms">
        {terms.map((x) => (
          <div class="set-row" key={x.term}>
            <span class="col-text">
              <span>{x.term}</span>
              {x.heard && <span class="hint">{t("Heard as: {words}", { words: x.heard })}</span>}
            </span>
            <button type="button" class="icon-btn" aria-label={t("Delete: {name}", { name: x.term })} onClick={() => save(terms.filter((y) => y !== x))}>
              <Icon name="trash" size={16} />
            </button>
          </div>
        ))}
        <form class="set-row" onSubmit={add}>
          <input value={term} maxLength={100} aria-label={t("How it should be written")} placeholder={t("How it should be written")} onInput={(e) => setTerm(e.currentTarget.value)} />
          <input value={heard} maxLength={100} aria-label={t("How it is heard (optional)")} placeholder={t("How it is heard (optional)")} onInput={(e) => setHeard(e.currentTarget.value)} />
          <button type="submit" class="btn ghost" disabled={!term.trim()}>
            {t("Add")}
          </button>
        </form>
      </div>
    </>
  );
}

function Action({ model: m }: { model: VoiceModelStatus }) {
  const voice = host.voice!;
  const button = (label: string, act: (id: VoiceModelStatus["id"]) => Promise<void>) => (
    <button type="button" class="btn ghost" aria-label={`${label}: ${NAMES[m.id]}`} onClick={() => void act(m.id)}>
      {label}
    </button>
  );
  switch (m.state) {
    case "none":
      return button(t("Download"), voice.download);
    case "downloading":
      return button(t("Cancel"), voice.cancel);
    case "ready":
      return button(t("Delete"), voice.remove);
    case "failed":
      return (
        <>
          {button(t("Try again"), voice.download)}
          {button(t("Delete"), voice.remove)}
        </>
      );
    default:
      return null;
  }
}
