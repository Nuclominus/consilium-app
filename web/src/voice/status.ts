import { useEffect, useState } from "preact/hooks";
import { host, type VoiceStatus } from "../host.js";
import { readSetting, saveSetting, watchSetting } from "../viewSettings.js";
import { HOLD_KEYS, type HoldKeyCode } from "./hold.js";

const KEY = "consilium-voice-key";

let status: VoiceStatus | null = null;
let asked = false;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

function load(): void {
  if (asked || !host.voice) return;
  asked = true;
  const set = (s: VoiceStatus | null) => {
    status = s;
    changed();
  };
  host.voice.onStatus(set);
  void host.voice.status().then(set, () => {});
  watchSetting(KEY, changed);
}

export const voiceStatus = (): VoiceStatus | null => status;

export function voiceKey(): HoldKeyCode | null {
  const saved = readSetting(KEY);
  if (saved === "none") return null;
  return saved && saved in HOLD_KEYS ? (saved as HoldKeyCode) : "AltRight";
}

export function setVoiceKey(key: HoldKeyCode | null): void {
  saveSetting(KEY, key === "AltRight" ? null : (key ?? "none"));
  changed();
}

export function useVoiceStatus(): VoiceStatus | null {
  const [, redraw] = useState({});
  useEffect(() => {
    const listener = () => redraw({});
    listeners.add(listener);
    load();
    listener();
    return () => void listeners.delete(listener);
  }, []);
  return status;
}
