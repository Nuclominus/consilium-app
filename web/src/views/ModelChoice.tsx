import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { shortError } from "../errors";
import { t } from "../i18n";
import { formatClock, PROVIDER_NAMES, type ModelQuestion } from "../model";
import type { ProviderId } from "../types";
import { loadModels } from "./ModelSelect";
import { SeatModelSelect } from "./PanelEditor";

/** A seat's model cannot go on: the person picks another one, and the same consilium continues. */
export function ModelChoice({ id, question, title, moderator }: { id: string; question: ModelQuestion; title: string; moderator: boolean }) {
  const { seat, from, reason, until } = question;
  const [pick, setPick] = useState<{ provider: ProviderId; model?: string }>(from);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Offer a working model right away, so that one click is enough.
  useEffect(() => {
    let live = true;
    void loadModels(from.provider).then((l) => {
      const other = l.models.find((m) => m.id === l.current && m.id !== from.model) ?? l.models.find((m) => m.id !== from.model);
      if (live && other) setPick((p) => (p === from ? { provider: from.provider, model: other.id === l.current ? undefined : other.id } : p));
    });
    return () => {
      live = false;
    };
  }, []);
  const send = (choice: { provider: ProviderId; model?: string } | { skip: true }) => {
    setBusy(true);
    setError(null);
    api.chooseModel(id, { seat, ...choice }).catch((e: Error) => {
      setBusy(false);
      setError(e.message);
    });
  };
  const same = pick.provider === from.provider && pick.model === from.model;
  return (
    <section class="system-note model-choice enter" role="group" aria-label={t("Another model: {name}", { name: title })}>
      <b>{t("{name}: {model} is unavailable", { name: title, model: [PROVIDER_NAMES[from.provider], from.model].filter(Boolean).join(" · ") })}</b>
      <span>{t("Reason: {reason}. Choose another model, and the consilium will go on from here.", { reason: shortError(reason, t) })}</span>
      <SeatModelSelect provider={pick.provider} model={pick.model} label={t("Another model: {name}", { name: title })} onChange={(provider, model) => setPick({ provider, model })} />
      <div class="model-choice-actions">
        <button type="button" class="btn primary small" disabled={busy || same} onClick={() => send(pick)}>
          {busy ? t("Continuing…") : t("Continue with this model")}
        </button>
        <button type="button" class="btn ghost small" disabled={busy} onClick={() => send({ skip: true })}>
          {moderator ? t("Do not replace") : t("Continue without this participant")}
        </button>
      </div>
      <small>{t("Without an answer, the consilium goes on by itself at {time}.", { time: formatClock(until) })}</small>
      {error && <span class="error">{t("Failed: {error}", { error })}</span>}
    </section>
  );
}
