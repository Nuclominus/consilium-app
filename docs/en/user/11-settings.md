# 11. Settings

[← Contents](README.md) · [Українська](../../uk/user/11-settings.md)

Settings open in a window of their own: press **Settings** at the bottom of the sidebar, choose **Consilium › Settings…** in the menu or press ⌘,. Changes apply at once, also in the main window.

<img src="img/settings.webp" width="640" alt="The settings window: sections on the left, theme, language and version on the right">

- **General.** The theme (light, dark or as in the system), the language, "Open at login", the participant panels, the app version and the check for updates.
- **Agents.** How Claude, Gemini and GPT are connected: a subscription or an API key. The **Agent settings** button opens the [step-by-step setup](01-getting-started.md#first-launch) with installation and permissions.
- **Voice input.** The model that recognizes speech, and the key for dictation. More [below](#voice-input).
- **Sessions.** The folder where consilia are stored. You can show it in Finder or choose another one. Sessions already saved stay in the old folder.
- **Limits.** How much of the 5-hour and weekly limits of Claude, Gemini and GPT is used, and when they reset.
- **Calls by agents.** Whether other agents may start a consilium, and the command that connects them. More in ["Calls from other agents"](08-agents-mcp.md).

## Voice input

Dictation is optional: it is off until you download a model. There are two; you can download one or both and switch between them.

<img src="img/settings-voice.webp" width="640" alt="The Voice input section: the Parakeet UK and Whisper models, the key for dictation, your terms">

| Model | Size | For whom |
|---|---|---|
| **Parakeet UK** (recommended) | 632 MB | Fast, made for Ukrainian and English. Needs macOS 14 or later |
| **Whisper** | 574 MB | Slower and takes more memory, but also runs on macOS 13 |

- **The download** can be cancelled. If the connection is lost, press "Try again": it goes on from the same place. The first start of a model takes up to a minute, after that it answers at once.
- **There is no language to choose:** both models tell Ukrainian from English themselves.
- **The key.** Instead of the right ⌥ you can choose the right ⌘, the right ⌃ or only the microphone button.
- **Your terms.** Consilium knows common development terms (pull request, worktree, Kubernetes) itself. If another name is recognized badly, add it here as it should be written. If that is not enough, put what appears instead of it into "How it is heard". Terms work at once, from the next phrase.
- **PR in Ukrainian speech.** The Ukrainian word "піар" also means public relations. It becomes "PR" only where the talk is about code: next to a number, a review, a branch or GitHub. To have it always, add the term "PR" heard as "піар".
- **Permission.** The first time, macOS asks about the microphone. If you refused, you can allow it in **System Settings › Privacy & Security › Microphone**.

> **Under the hood.** Opening the Agents section checks whether you are signed in to each agent, as the setup does. In the browser with `consilium serve` the settings are a page, not a window.
