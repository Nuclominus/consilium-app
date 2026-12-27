import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { PROVIDER_NAMES } from "../model";
import type { ProviderModels } from "../types";
import { t } from "../i18n";
import { Dropdown } from "./Dropdown";

/** One lookup per provider for the whole page life: it opens an agent session on the server. */
const cache = new Map<string, Promise<ProviderModels>>();
export function loadModels(provider: string): Promise<ProviderModels> {
  let p = cache.get(provider);
  if (!p) {
    p = api.models(provider).catch((err: Error) => ({ provider, models: [], current: null, error: err.message }) as ProviderModels);
    cache.set(provider, p);
    void p.then((r) => r.error && cache.delete(provider));
  }
  return p;
}

/** Drop cached lists after a provider switched between subscription and API key. */
/** One provider's models, or everyone's. */
export function forgetModels(provider?: string): void {
  if (provider) cache.delete(provider);
  else cache.clear();
}

/** Agents name models like "Default (recommended)"; the brackets only add noise in a narrow select. */
export function plainModelName(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*$/, "").trim() || name;
}

/**
 * Provider name plus a model picker. The list comes from the agent itself over ACP.
 * `preset` is the panel's model; an empty value means "as the panel / as the agent starts".
 */
export function ModelSelect({ provider, preset, value, onChange, label }: { provider: string; preset?: string; value: string; onChange: (v: string) => void; label: string }) {
  const [list, setList] = useState<ProviderModels | null>(null);
  useEffect(() => {
    let live = true;
    setList(null);
    void loadModels(provider).then((r) => live && setList(r));
    return () => {
      live = false;
    };
  }, [provider]);

  const name = PROVIDER_NAMES[provider] ?? provider;
  const fallbackLabel = preset ?? (list?.current ? plainModelName(list.models.find((m) => m.id === list.current)?.name ?? list.current) : t("default model"));
  if (!list || list.models.length === 0) {
    return (
      <span class="model-pick">
        <span class={`tag${list ? "" : " pending"}`} title={list?.error ?? t("Asking the agent which models are available…")}>
          {name} · {preset ?? (list ? t("agent's model") : t("models…"))}
        </span>
      </span>
    );
  }
  // Without a panel model the first row already names the agent's current one: do not list it twice.
  const shown = preset ?? list.current;
  return (
    <span class="model-pick">
      <Dropdown
        label={label}
        value={value}
        onChange={onChange}
        groups={[
          {
            options: [
              { value: "", label: `${name} · ${fallbackLabel}` },
              ...list.models.filter((m) => m.id !== shown).map((m) => ({ value: m.id, label: `${name} · ${plainModelName(m.name)}`, title: m.description ?? m.name })),
            ],
          },
        ]}
      />
    </span>
  );
}
