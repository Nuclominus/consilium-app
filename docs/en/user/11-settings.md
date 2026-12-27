# 11. Settings

[← Contents](README.md) · [Українська](../../uk/user/11-settings.md)

Settings open in a window of their own: press **Settings** at the bottom of the sidebar, choose **Consilium › Settings…** in the menu or press ⌘,. Changes apply at once, also in the main window.

<img src="img/settings.webp" width="640" alt="The settings window: sections on the left, theme, language and version on the right">

- **General.** The theme (light, dark or as in the system), the language, "Open at login", the participant panels, the app version and the check for updates.
- **Agents.** How Claude, Gemini and GPT are connected: a subscription or an API key. The **Agent settings** button opens the [step-by-step setup](01-getting-started.md#first-launch) with installation and permissions.
- **Sessions.** The folder where consilia are stored. You can show it in Finder or choose another one. Sessions already saved stay in the old folder.
- **Limits.** How much of the 5-hour and weekly limits of Claude, Gemini and GPT is used, and when they reset.
- **Calls by agents.** Whether other agents may start a consilium, and the command that connects them. More in ["Calls from other agents"](08-agents-mcp.md).

> **Under the hood.** Opening the Agents section checks whether you are signed in to each agent, as the setup does. In the browser with `consilium serve` the settings are a page, not a window.
