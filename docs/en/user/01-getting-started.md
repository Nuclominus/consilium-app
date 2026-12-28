# 1. Getting started

[← Contents](README.md) · [Українська](../../uk/user/01-getting-started.md)

## Installing

Download the `.dmg` from the [releases page](https://github.com/Nuclominus/consilium-app/releases), open it and drag Consilium into Applications. The app runs on Macs with Apple Silicon.

## Updates

Consilium checks for new versions by itself: a few seconds after it starts, then every few hours. As soon as there is a new version, a "Version X is available" card appears at the bottom of the sidebar, above Settings. Press **Update**: the download starts, and the button shows its percentage. When the download is complete, the app installs the update and restarts on the new version by itself. Until you press "Update", nothing is downloaded or installed.

The restart comes right after the download, so send or copy a half-written question first: it is not kept. If the download fails, the card says so, and **Try again** starts it over.

Normally no password is needed. If macOS asks for one to add a "helper tool", your account cannot change Consilium in Applications: for example, another user of this Mac put it there. After an install with a password the app belongs to the system, so macOS asks again next time. To stop that, quit Consilium, delete it from Applications and drag it there again from the `.dmg`. Your sessions and settings stay. On an account without administrator rights, the administrator's password is always needed.

![The update card in the sidebar, before and during the download](img/update.webp)

To check by hand, use **Consilium → Check for Updates…** in the menu or the same button in [**Settings › General**](11-settings.md). When the sidebar is collapsed, a green arrow button above the settings shows that a new version is available; during the download a progress bar appears under the arrow.

If a consilium is running when it is time to restart, Consilium asks first: restarting stops the agents, and there will be no report. You can pick "Later": the card keeps a **Restart to update** button, and if you don't press it, the update installs when you quit Consilium.

> **Under the hood.** The app reads the latest release on the [releases page](https://github.com/Nuclominus/consilium-app/releases) and installs an update only if it is signed with the same Apple certificate as the installed version. Automatic updates work from the version that introduced them: from an older version, update once by hand with the `.dmg`. The "Consilium Dev" build never updates itself.

### Version and change log

The version you have is in [**Settings › General**](11-settings.md). The list icon in the bottom right corner of the home screen opens the release page of this version on GitHub, with its changes in Ukrainian and English.

## Reporting a bug

The bug icon next to it opens a new GitHub issue in your browser with a short template: what happened, how to repeat it, what you expected. Consilium adds only its own version and your macOS version. Nothing is sent until you submit the issue yourself; you need a GitHub account, and issues are public, so leave out private data.

## First launch

On first launch Consilium walks you through a short setup. You can open it again at any time: menu **File › Agent settings** or the "Agent settings" button in **Settings › Agents**.

1. **Welcome.** A short note on how a consilium works.
2. **Agent check.** Consilium looks for the agents' CLIs on your computer and checks that you are signed in. Two ready agents are enough to work.
3. **Install.** For missing agents it shows the install command. Consilium installs nothing by itself: copy the command or press "Open in Terminal", then "Check again". If an agent is installed but its version is too old for Consilium (currently Claude Code before 2.1.352 and Antigravity before 1.5.22), a yellow "update to …" mark appears next to the version, and its tooltip says what will not work. `consilium doctor` shows the same.
4. **Connection.** For each agent choose **Subscription** or **API key**. The "Sign in" button opens the subscription sign-in in the CLI itself, so Consilium never sees your passwords.
5. **Sessions folder.** Where consilia are stored (`~/Documents/Consilium` by default).
6. **Agent permissions.** Agents only think, search the web and read the materials you give them.
7. **Calls from other agents.** Whether Claude Code, Codex and other agents may call a consilium themselves (see [section 8](08-agents-mcp.md)).
8. **Trial consilium.** A demo that spends no limits, or a short real question.

You can skip the install and connection steps and come back to them later.

<img src="img/onboarding-check.webp" width="640" alt="The Agent check step: Claude, Gemini and ChatGPT are installed and ready">

## Subscription or API key

<img src="img/onboarding-connect.webp" width="640" alt="The Connection step: a Subscription or API key switch for each agent">

| | Subscription | API key |
|---|---|---|
| What you need | The agent's CLI signed in to your plan | A key from the provider's account |
| Billing | From the subscription's limits | Per token |
| Claude | Claude Pro, Max or Ultra | Anthropic API |
| Gemini | Google AI Pro or Ultra (`agy` CLI) | Gemini API |
| GPT | ChatGPT Plus or Pro (`codex` CLI) | OpenAI API |

The key is checked right away (by asking for the model list, which spends no tokens). In the macOS app it is stored encrypted in the Keychain. Instead of saving the key you can set an environment variable or a Keychain item named `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` or `OPENAI_API_KEY`.

If the file with the saved connections is damaged or cannot be opened, Consilium says so on the home screen and in the agent settings. Until you set the connections again, all agents work through their subscriptions. When you save a connection, a copy of the damaged file stays next to it, with `.unreadable-` and the time in its name.

> **Under the hood.** In subscription mode Consilium starts the providers' official CLIs over the Agent Client Protocol (ACP) and deliberately removes API keys from their environment, so usage comes from the subscription. In key mode Consilium calls the API itself, and that agent's CLI is not needed.

## Language and theme

You can change the language and theme in [**Settings › General**](11-settings.md): press **Settings** at the bottom of the sidebar or ⌘,. The interface is Ukrainian or English. The theme is light, dark or follows the system. Consilium remembers your choice after a restart. Agents answer in the language of the question by default.
