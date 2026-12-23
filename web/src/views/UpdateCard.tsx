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
 * A new version on offer: a card above the sidebar's settings row, or a button in the rail.
 * Its button downloads the update and shows the progress; the app then restarts by itself.
 * The card folds open (height and opacity together), so the rows under it don't jump.
 */
export function UpdateCard({ rail }: { rail: boolean }) {
  const update = useUpdate();
  const open = !!update.version;
  // Keep the last version on screen while the card folds away.
  const [version, setVersion] = useState("");
  useEffect(() => {
    if (update.version) setVersion(update.version);
  }, [update.version]);

  const percent = update.state === "downloading" ? (update.percent ?? 0) : update.state === "installing" ? 100 : null;
  const install = () => void host.installUpdate?.().catch(() => {});

  const text =
    update.state === "ready"
      ? t("Version {version} is ready", { version })
      : update.failed
        ? t("Could not update to {version}", { version })
        : t("Version {version} is available", { version });
  const action =
    update.state === "downloading"
      ? t("Downloading {percent}%", { percent: percent ?? 0 })
      : update.state === "installing"
        ? t("Installing…")
        : update.state === "ready"
          ? t("Restart to update")
          : update.failed
            ? t("Try again")
            : t("Update");
  const label = `${text}. ${action}`;
  const fill = percent === null ? null : <span class="update-fill" style={{ width: `${percent}%` }} aria-hidden="true" />;

  return (
    <div class={`fold update-fold${open ? " open" : ""}`} aria-hidden={!open} inert={!open}>
      <div class="fold-in">
        {rail ? (
          <button type="button" class="rail-btn update-rail" aria-label={label} title={label} disabled={percent !== null} onClick={install}>
            <Icon name="download" />
            {fill ? <span class="update-track">{fill}</span> : <span class="update-dot" aria-hidden="true" />}
          </button>
        ) : (
          <div class="update-card">
            <div class="update-text" role="status">
              <Icon name="download" size={16} />
              <span>{text}</span>
            </div>
            <button type="button" class={`btn small update-btn${fill ? " loading" : ""}`} disabled={percent !== null} onClick={install}>
              {fill}
              <span class="update-label">{action}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
