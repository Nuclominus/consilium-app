# Shared context pack: design

[Українська](../../uk/design/context-pack.md) · **English**

> Agreed 2026-12-08, implemented (see "What was done" at the end). The second step of the recommendation from [research/project-context.md](../research/project-context.md), section 9. The first step (isolating the participants) was merged in PR 13.

## Goal

When a question is about an existing project, all participants start from **one and the same** set of knowledge about it. That set holds only what is relevant to the question, not the whole project.

What has to hold for that:
- Every participant gets the same bytes. Consilium writes the pack's hash into the transcript so this can be checked.
- Participants don't see the project directly: they have no `cwd` in it and don't get their own CLI memory.
- The person sees what went into the pack and why, and can change it before the debate starts.
- The pack has a limited size: the starting conditions must not eat the subscription limits.

## What changes for the person

The "New question" screen gets a **Project** field: a folder with code and documentation. It differs from the current "Context": materials from "Context" are copied whole, the project is not.

A **"Preparing context"** stage is added before the first round:

1. **Index** (done by code, no model, a few seconds).
2. **Selection** (one answer from the librarian, see below).
3. **Review by the person**: Consilium shows the list, where you can turn off what is not needed, add a file and press "Start the consilium". This is the very "hard stop" discussed earlier: without it the debate doesn't start.

In the CLI: `consilium ask "…" --project ~/code/app` prints the pack's contents and asks `Start? [Y/n/e]` (`e` opens `PACK.md` in the editor). `--yes` skips the question.

## 1. Project index (deterministic)

Consilium itself, with no model, walks the project folder. It respects `.gitignore` and the current `SKIP_DIRS` (`.git`, `node_modules`, `dist`…) and builds `index.md`:

- **Tree** to depth 3, with the file count and size of each branch.
- **README** at the root and in first-level folders: the full text up to 20 KB, then only headings.
- **Documentation**: all `*.md`, `*.mdx`, `*.rst`, `*.adoc` in `docs/`, `doc/`, `adr/`, `rfcs/` and at the root. For each file the path, size, last commit date and contents (H1–H3 headings with line numbers).
- **Dependency manifests**: `package.json`, `pyproject.toml`, `requirements*.txt`, `go.mod`, `Cargo.toml`, `Gemfile`, `pom.xml`, `build.gradle*`. The name, version and list of direct dependencies are taken from them.
- **Snapshot**: the current commit (`git rev-parse HEAD`), whether there are uncommitted changes, the date.

**What deliberately stays out of the index:** `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.claude/`, `.agents/`, `.codex/`, `.gemini/`. These are instructions and memory of specific CLIs, and that is a separate topic (see section 5).

## 2. Selection for the question

The **librarian** selects: a separate turn of the moderator's model (Claude by default), which takes no part in the debate. It gets the question and `index.md` and can read the project's files read-only, because parity doesn't apply to it. It returns JSON:

```json
{"items": [
  {"path": "docs/architecture.md", "lines": "40-180", "reason": "describes the caching layer the question is about"},
  {"path": "README.md", "reason": "general overview and how to run"},
  {"path": "src/cache/index.ts", "reason": "the implementation the documentation refers to"}
 ],
 "summary": "2–4 sentences: what this project is, without judgments",
 "not_included": ["docs/deploy.md: not relevant to the question"]}
```

Rules for the librarian: take sections rather than whole files where possible; stay within the budget; justify every item; draw no conclusions on the question itself.

Why a librarian and not just keyword search: keywords hardly find "the caching layer description" if the question says "slow". **Risk:** the moderator's model decides by itself what matters, and this can shift the emphasis. What reduces it:
- the person reviews the list;
- every decision has an explanation, and `not_included` shows what was dropped;
- in later steps participants will be able to ask for extra files, and everyone gets what was asked for (a shared findings log).

**A fallback without a model** (`selection: keyword`): ranking documentation sections by matches with the question (BM25) within the budget. It turns on when the moderator is unavailable, or by a setting.

## 3. The pack

The folder `<session>/materials/project/`:

```
materials/project/
  PACK.md          ← start here
  index.md         ← the project index (section 1)
  files/README.md
  files/docs/architecture.md#L40-180.md   ← a cut-out section with a "source, lines, commit" header
  files/src/cache/index.ts
```

`PACK.md` holds: the question, the project name, the snapshot's commit and date, the librarian's short description, a "what is included and why" table, "what was dropped", the pack's size and SHA-256.

Participants get the pack as ordinary materials. The first round's prompt says: "You know about the project only what is in `materials/project/`. Start with `PACK.md`". Nothing else needs to change: the current read boundary (the session folder only) is already the same for everyone, Codex included.

**Budget:** 160 KB of text by default (≈40k tokens). That is enough for the README, a few documentation sections and a few code files, and each participant's cold start doesn't double in cost. If the selection exceeds the budget, Consilium drops items from the end of the list and shows this to the person.

## 4. Report and transcript

- `transcript.json` records `project.path`, `commit`, `dirty`, `pack_sha256`, the pack's contents and the librarian's turn (as a separate record).
- `report.md` gets a **"Project context"** section: the commit, the list of what was included with reasons and a link to `PACK.md`.
- The "Report" screen has a "Context" block above the summary: a collapsed list of the pack's files.

## 5. CLI memory (optional)

An "Add agents' memory" switch: Consilium looks for `CLAUDE.md` / `AGENTS.md` / `GEMINI.md` and `.claude/rules`, `.agents/rules` in the project. If the person chooses so, they go into the pack as a separate section "Agent notes (generated, may be outdated)", with each file's change date. All participants get them equally. Automatic memory (`~/.claude/projects/…/memory/`) is not pulled in: it is private and tied to the machine. The switch is off by default.

## 6. Panel config

```yaml
context:
  budget_kb: 160          # pack size
  selection: librarian    # librarian | keyword
  review: true            # wait for the person's approval
  agent_notes: false      # section 5
```

## 7. What is not part of this step

- Gradual code disclosure in phases and a shared findings log: these are the next steps. The pack is made so they can be added later: files of new phases will go into the same `materials/project/files/`.
- Embeddings, vector search, MCP servers.
- Changes to the debate rounds themselves.

## Answers to the questions (2026-12-08)

1. **Who selects:** the moderator as librarian by default, keyword search as an option and as a fallback if the librarian doesn't answer.
2. **Budget:** 160 KB.
3. **Review by the person:** always in the web UI; in the CLI it asks Y/n, `--yes` skips.
4. **Agent notes:** available, off by default.

## What was done

- `src/project/indexer.ts`: the index (`git ls-files`, document headings, manifests; agent files separately).
- `src/project/selection.ts`, `librarian.ts`: the librarian's prompt and parsing its JSON (paths outside the index are dropped), BM25 search over documentation sections, the fallback to it.
- `src/project/pack.ts`: `materials/project/` (PACK.md, index.md, files/, pack.json), budget, SHA-256.
- `src/project/context.ts`: the draft, the preview for review, applying the person's edits.
- Server: `GET /api/context/peek`, `POST /api/context/prepare`, `POST /api/sessions` with `context: {draft, items, agentNotes}`; a draft lives for an hour.
- Participants get "start with materials/project/PACK.md" in the prompt, and the report and transcript have a "Project context" section with the hash.
- CLI: `ask --project <dir> [--selection keyword] [--budget 160] [--agent-notes] [--yes]`.
- Web UI: a "Project" card on the question screen, a "Context for participants" screen.
- A deviation from section 6: the settings are set per session (the "Project" card or CLI options), not in the panel YAML. They can move to the panel later if needed.
