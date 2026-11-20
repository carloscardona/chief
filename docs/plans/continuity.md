# Plan: continuity for Chief's projects

Ideas borrowed from Subfloor ("the DB is the agent, the session is disposable"), adapted to Chief. We are **not** integrating Subfloor. It's Linux-only and overlaps with Chief.

**Goal:** a project keeps its knowledge, blockers and results in one durable place, so new agents don't start from zero and nothing important lives only in chat history.

**Status:** #1 and #2 are built (see the README's "Project notebook"). As built, the file is the only copy (no index kept in state), `Project.notes` moved into a Notes section, and workers file `FACT:`/`SHIPPED:`/`FLAG:` lines from their reports instead of getting a tool.

**Order of work:** 1 → 2 → 3, then 4 as ongoing small steps. 5 is optional and comes later.

---

## 1. Project notebook — done (Nov 20, 2026)

**Problem.** Workers start with zero context. Decisions ("leave Fri Apr 9, Tuscany Suites, ~$2k") and found facts (venue, show time, confirmation numbers) live only in Chief's chat and in scattered `.md` files. Every new agent re-researches them, and Chief's own memory of them fades as the conversation grows.

**Design.**
- **Storage:** add a notebook to each project, at `~/.chief/workspaces/<project>/NOTEBOOK.md`.
  - It's a Markdown file the user can open and edit, and Chief writes it through code.
  - Keep a small structured index in state for the UI and the snapshot.
- **Sections and entry fields:**
  - Sections: `Decisions`, `Facts`, `Shipped`, `Flags` (Flags are added in #2).
  - Each entry is one line: an id, the date, the text, a short *why*, and its source. The source is an agent id, `user` or `chief`.
- **Tools for Chief** (in `server/tools.ts`):
  - `note(project_id, kind: 'decision'|'fact'|'shipped', text, why?)` adds an entry and returns its id.
  - `revise_note(id, text?, why?, remove?)` changes an entry. When a decision changes, keep the old one marked *superseded* rather than deleting it.
  - `read_notebook(project_id)`.
- **Prompts** (`server/prompts.ts`):
  - **Chief:** record a decision as soon as the user makes or confirms one. Record facts an agent verified that are likely to be needed again. When a task's deliverable is done, add a `Shipped` entry with its file path. Never record secrets (passwords, card numbers, full confirmation codes); write "in the email from X" instead.
  - **Workers:** `workerSystem()` appends the project's notebook, newest first, capped at about 3k characters. It includes the most recent decisions, all open flags, and the facts. The worker's instructions say: "Don't re-research facts in the notebook; if you find one is wrong, say so in your report."
- **Snapshot:** the `<state>` line for each project shows `notebook: N decisions, M facts, K open flags`. Chief calls `read_notebook` when it needs the details.
- **UI** (Mission control, project view):
  - A **Notebook** section with tabs Decisions / Facts / Shipped.
  - Inline edit and delete; any change made in the UI is marked source `user`.
  - It also shows when the file has been edited outside Chief (re-read on mtime change, the same as playbooks).
- **Bots:** they can't write the notebook. `inBotTurn()` blocks the tools that change it.

**Edge cases.**
- If a project has no folder, the notebook still lives in state.
- If the user edits the file and it no longer parses, keep the raw text, show "couldn't read, open the file", and never overwrite it.

**Done when:** a second agent on a project gets the decisions and facts in its brief without Chief retyping them, and the user can see and edit them in the project view.

---

## 2. Flags (blockers that don't get lost) — done (Nov 20, 2026)

**Problem.** "Blocked" is just a task status with an optional note. A blocker isn't tracked on its own, isn't linked to what it blocks, and its resolution isn't kept.

**Design.**
- **Data:** a flag is a notebook entry of kind `flag`, with these fields:
  - `text`, `task_id?` and `opened_at`
  - `waiting_on: 'user'|'external'|'agent'`
  - `resolved_at?` and `resolution?`
- **Tools:** `raise_flag(project_id, text, task_id?, waiting_on)` and `resolve_flag(id, resolution)`.
  - Raising a flag on a task sets the task to `blocked`.
  - Resolving the task's last open flag sets it back to `todo`, or `in_progress` if an agent is on it.
- **Workers:** a worker's report can include a `FLAG:` line, and Chief turns it into a flag. Alternatively, give workers a narrow `raise_flag` tool through the existing worker MCP, limited to the worker's own project.
- **Check-ins** (`server/checkins.ts`): add an "Open flags" group, oldest first, with age and `waiting_on`. Flags waiting on the user go to the top of the check-in note.
- **UI:**
  - Open flags appear at the top of the project view and on the blocked task, with a **Resolved…** button that asks for a one-line resolution.
  - Resolved flags are folded away but kept.

**Done when:** a blocker raised by Chief or an agent stays visible in the project view and in every check-in until it's resolved, and the resolution is kept.

---

## 3. Deliverables that freeze when finished

**Problem.** After a project is done, "what did we decide or produce?" means digging through chat or files that may have been edited since.

**Design.**
- **Freezing a deliverable:** when Chief adds a `Shipped` entry with a file path, Chief copies the file to `<project>/shipped/<YYYY-MM-DD>-<name>` and records the copy's path and a hash. The copy is read-only (chmod 444).
- **Finishing a project** (status `done`):
  - Chief writes a short `SUMMARY.md` from the notebook: the final decisions, what shipped, and the open questions.
  - The whole notebook is marked read-only in the UI. "Reopen project" makes it editable again.
- **Answering later questions:** add a Chief prompt rule. "What did we decide/produce for X" is answered from the notebook and the shipped files first, citing them.

**Done when:** the Vegas plan, once marked done, has a frozen `trip-plan` copy and a summary, and Chief answers questions about it from those.

---

## 4. More rules in code, not prompts (ongoing, small)

Chief already enforces approvals, the n8n proxy rules, model switches, the task/project check and bot limits in code. Next candidates, one small change and one test each:

1. **Workers write only inside their project folder** (or the scratch folder for errands). Enforce this in the policy check for Edit/Write paths, with an approval for anything outside. Check what `server/policy.ts` already covers first.
2. **Destructive shell commands always ask**, whatever the autonomy setting: `rm -rf` outside the workspace, `git push --force`, `git reset --hard`, and disk tools.
3. **Notebook scope:** an agent's tools can only read or write its own project's notebook.
4. **Shipped files are immutable:** an edit to `shipped/` is refused.

---

## 5. Optional, later: a persistent project lead

Each project keeps one named lead agent whose conversation is resumed across tasks instead of starting new workers. Only do this if #1 turns out not to be enough. The notebook should carry most of the continuity, and long-lived sessions cost context and usage.

---

## Files likely touched

| Area | Files |
| --- | --- |
| Types | `shared/types.ts`: `NotebookEntry`, `Project.notebook` index |
| Storage | new `server/notebook.ts` (read/parse/write `NOTEBOOK.md`, mtime watch, freezing); `server/store.ts` |
| Tools | `server/tools.ts`: note, revise_note, read_notebook, raise_flag, resolve_flag |
| Prompts | `server/prompts.ts`: Chief's rules, `workerSystem()` notebook block, snapshot line |
| Check-ins | `server/checkins.ts`: Open flags group |
| Policy | `server/policy.ts`: path and destructive-command rules |
| UI | `src/Mission.tsx` (project view: Notebook, Flags), a new `src/Notebook.tsx`, `src/styles.css` |
| Docs | README section "Project notebook" |

## Tests (same style as `server/*.test.ts`, temp `CHIEF_HOME`, `CHIEF_MOCK=1`)

- **Notebook:**
  - Entries round-trip through the file; a user edit is picked up.
  - A file that doesn't parse is never overwritten.
  - Secrets-looking text is refused (card or long numbers).
- **Worker brief:** it includes the notebook capped at about 3k characters, with flags and recent decisions first.
- **Flags:** raising one blocks the task, and resolving the last one unblocks it. Open flags appear in `review()`, and resolved ones don't.
- **Freezing:** the copy exists and is read-only, and the hash is recorded. A done project gets `SUMMARY.md`.
- **Policy:** a write outside the project asks for approval, a destructive command asks, and an edit to `shipped/` is refused.
- **Bots:** the tools that change the notebook are blocked in bot turns.

## Out of scope

- Integrating Subfloor
- Multi-repo or team features
- Syncing the notebook anywhere off this Mac
