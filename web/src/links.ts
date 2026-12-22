/** The public repository: releases and issues live there, the source repository is private. */
const REPO = "https://github.com/Nuclominus/consilium-app";

export const changelogUrl = (version: string): string => `${REPO}/releases/tag/v${version}`;

/**
 * A new issue with the template filled in. Only the versions are added, and the person sees the
 * text before sending it. No `labels` parameter: GitHub answers 404 to people who cannot set labels.
 */
export function bugReportUrl(t: (key: string) => string, version: string, macos?: string): string {
  const body = [
    `### ${t("What happened")}`,
    "",
    "",
    `### ${t("How to repeat it")}`,
    "",
    "1. ",
    "",
    `### ${t("What you expected")}`,
    "",
    "",
    "---",
    `Consilium ${version}`,
    `macOS ${macos ?? ""}`.trim(),
  ].join("\n");
  return `${REPO}/issues/new?${new URLSearchParams({ body })}`;
}
