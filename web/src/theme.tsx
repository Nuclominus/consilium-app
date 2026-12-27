import { useEffect, useState } from "preact/hooks";
import { withTransition } from "./motion";
import { readSetting, saveSetting, watchSetting } from "./viewSettings";

export type Theme = "light" | "dark";
/** What the person picked: a fixed theme, or follow the system. */
export type ThemeMode = Theme | "system";

const KEY = "consilium-theme";
const MODE_EVENT = "consilium-theme-mode";
const query = () =>
  typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
const systemDark = () => query()?.matches ?? false;

/** The person's own choice; with nothing stored the app follows the system. */
export function themeMode(): ThemeMode {
  const v = readSetting(KEY);
  return v === "light" || v === "dark" ? v : "system";
}

export function currentTheme(): Theme {
  const mode = themeMode();
  return mode === "system" ? (systemDark() ? "dark" : "light") : mode;
}

function apply(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  window.dispatchEvent(new CustomEvent("consilium-theme", { detail: theme }));
}

/** Call once before the first render, so the page never flashes the other theme. */
export function initTheme(): void {
  apply(currentTheme());
  query()?.addEventListener("change", () => {
    if (themeMode() === "system") withTransition(() => apply(currentTheme()));
  });
  watchSetting(KEY, follow);
}

export function setThemeMode(mode: ThemeMode): void {
  saveSetting(KEY, mode === "system" ? null : mode);
  follow();
}

function follow(): void {
  window.dispatchEvent(new CustomEvent(MODE_EVENT, { detail: themeMode() }));
  const theme = currentTheme();
  if (theme === document.documentElement.dataset.theme) return;
  withTransition(() => apply(theme));
}

/** The resolved light or dark theme, re-rendering the caller when it changes. */
export function useTheme(): Theme {
  const [theme, set] = useState<Theme>(currentTheme);
  useEffect(() => {
    const on = (e: Event) => set((e as CustomEvent<Theme>).detail);
    window.addEventListener("consilium-theme", on);
    return () => window.removeEventListener("consilium-theme", on);
  }, []);
  return theme;
}

export function useThemeMode(): ThemeMode {
  const [mode, set] = useState<ThemeMode>(themeMode);
  useEffect(() => {
    const on = (e: Event) => set((e as CustomEvent<ThemeMode>).detail);
    window.addEventListener(MODE_EVENT, on);
    return () => window.removeEventListener(MODE_EVENT, on);
  }, []);
  return mode;
}
