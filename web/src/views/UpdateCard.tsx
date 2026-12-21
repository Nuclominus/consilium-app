import { useEffect, useState } from "preact/hooks";
import { host, type UpdateState } from "../host";
import { t } from "../i18n";
import { Icon } from "./icons";

/** The desktop app's update state; stays idle in a plain browser and in the dev build. */
function useUpdate(): UpdateState {
  const [state, setState] = useState<UpdateState>({ state: "idle" });
  useEffect(() => {
    let live = true;
    void host.updateState?.().then((s) => live && s && setState(s), () => {});
    const off = host.onUpdate?.(setState);
    return () => {
      live = false;
      off?.();
    };
  }, []);
  return state;
}

/**
 * A downloaded update waiting for a restart: a card above the sidebar's settings row, or a button
 * in the rail. It folds open (height and opacity together) when the download is in, so the rows
 * under it don't jump.
 */
export function UpdateCard({ rail }: { rail: boolean }) {
  const update = useUpdate();
  const [busy, setBusy] = useState(false);
  const ready = update.state === "ready" && !!update.version;
  // Keep the last version on screen while the card folds away.
  const [version, setVersion] = useState("");
  useEffect(() => {
    if (ready && update.version) setVersion(update.version);
  }, [ready, update.version]);

  const restart = () => {
    setBusy(true);
    // The app may ask first (a consilium is running) and the person may say "Later".
    void host.installUpdate?.().finally(() => setBusy(false));
  };
  const label = t("Restart to update to {version}", { version });

  return (
    <div class={`fold update-fold${ready ? " open" : ""}`} aria-hidden={!ready} inert={!ready}>
      <div class="fold-in">
        {rail ? (
          <button type="button" class="rail-btn update-rail" aria-label={label} title={label} disabled={busy} onClick={restart}>
            <Icon name="download" />
            <span class="update-dot" aria-hidden="true" />
          </button>
        ) : (
          <div class="update-card" role="status">
            <div class="update-text">
              <Icon name="download" size={16} />
              <span>{t("Version {version} is ready", { version })}</span>
            </div>
            <button type="button" class="btn small update-btn" disabled={busy} onClick={restart}>
              {t("Restart to update")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
