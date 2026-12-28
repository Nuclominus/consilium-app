# 9. Privacy and security

[← Contents](README.md) · [Українська](../../uk/user/09-privacy.md)

## What agents can do

- search and read pages on the web;
- read the files, folders and links you give them.

## What agents cannot do

- write or change files;
- run commands;
- read anything outside their session's materials.

<img src="img/onboarding-permissions.webp" width="640" alt="What agents can do: allowed and forbidden">

## Equal terms for all participants

Agents start without your own settings, hooks, plugins, global instructions and CLI memory. This way no participant knows more about you than the others. If something still differs (for example, Gemini's global rules), the agent check warns you.

## Where your data is

- Everything runs on your computer. Sessions live in your sessions folder. [Decisions](10-decisions.md) live in `~/.config/consilium/decisions.json`.
- Subscription passwords are entered only in the CLIs themselves, and Consilium never sees them.
- API keys are stored encrypted in the Keychain.
- [Dictation](02-asking.md#dictation) is recognized on this Mac. The recording of your voice stays in memory, is not sent anywhere and is not saved. Only the model itself comes from the network, when you press the button.
- The built-in server accepts connections only from this computer (`127.0.0.1`) and only with a one-time token.

> **Under the hood.** The limits are set for each agent separately: ACP permissions, forbidden tools, an isolated Codex settings folder and read-only mode for its shell.
