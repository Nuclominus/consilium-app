import { host } from "../host";
import { t } from "../i18n";
import { bugReportUrl, changelogUrl } from "../links";
import { Icon } from "./icons";

/** The home screen's bottom right corner: what changed in this version, and a bug report. */
export function AppLinks({ version }: { version: string }) {
  return (
    <div class="app-links">
      <a class="icon-btn" href={changelogUrl(version)} target="_blank" rel="noreferrer" aria-label={t("Change log")} title={t("Change log")}>
        <Icon name="changelog" size={18} />
      </a>
      <a class="icon-btn" href={bugReportUrl(t, version, host.systemVersion)} target="_blank" rel="noreferrer" aria-label={t("Bug report")} title={t("Bug report")}>
        <Icon name="bug" size={18} />
      </a>
    </div>
  );
}
