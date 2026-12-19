# 3. Spaces and the librarian

[← Contents](README.md) · [Українська](../../uk/user/03-spaces.md)

## What a space is

A space is your project's folder added to Consilium. A space's chats are grouped separately in the sidebar, and before each consilium the space's librarian picks files from the folder for the question.

Add a space with the **+** button next to "Spaces" in the sidebar. After that you can mention the space with `@` in the question box: it becomes a chip in the text. One question can mention several spaces.

<img src="img/mention.webp" width="640" alt="Typing @ in the question box shows the list of spaces">

## The librarian

Participants don't see the whole project. The librarian prepares a **context pack** for them:

1. It reads the project index, picks files and sections for the question and explains the choice.
2. It shows the list: what went in, how much space it takes and why.
3. You check the list, add a file or a fragment (`path:40-80`) or remove what is not needed.
4. After **"Approve and start"** all participants get the same pack.

<img src="img/librarian.webp" width="640" alt="The librarian has picked project files, the list waits for approval">

If several spaces are mentioned, each has its own librarian with its own limit, and the list opens once all of them finish.

## Space settings

A space's settings set:

- **how files are picked:** the librarian (a model) or keyword search (faster, but less precise);
- **the text limit**, from 160 KB to 2 MB. Above 512 KB every participant needs a large context window, and limits are spent faster;
- **images and PDFs:** whether to add them separately, outside the text limit;
- **agent notes** (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`): only if you choose so, as a separate section, the same for everyone.

> **Under the hood.** The chosen fragments are copied into the session folder (`materials/project/`), so all participants read the same copy even if the project changes in the meantime. Each pack's hash is written into the report. Files that look like secrets (`.env`, keys, certificates) never get into the index.
