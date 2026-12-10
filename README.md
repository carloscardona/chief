# Chief

Your AI chief of staff, on your Mac. You talk to Chief about anything you're working on. It turns the
work into tasks, runs a team of agents on them, follows up when they finish, checks in, and asks
before anything risky. You watch every agent live in one place.

**It works with what you already have:**
- **Your AI subscriptions and models:** Claude Code and Codex on the subscriptions you already pay
  for, free local models in LM Studio, and hundreds of others through OpenRouter or Stav, with your own
  key and a cost limit.
- **n8n:** Chief runs your workflows (with your OK unless you allow a workflow to run without
  asking), and can build and fix workflows for you.
- **Other agents and bots:** they get their own key, send Chief work, and receive the result when
  it's done, by checking back or through a webhook.


https://github.com/user-attachments/assets/99b60dd8-c450-4904-a7df-2aac4188a6ff


![Chief with two projects: the chat on the left, and Mission control on the right showing four agents at work](docs/images/mission-control.jpg)

**What makes it different:**
- **Your subscriptions, not API bills.** When one runs out, the work moves to another (Claude ↔
  Codex, or a free local model), with a structured handoff.
- **Risky steps wait for you.** Pushing code, sending email, deleting outside the project: the
  agent pauses, and you approve, decline or edit the step first. These rules are enforced in code,
  not just requested in a prompt.
- **You see everything.** Every agent streams what it does, live: searches, files, commands, its
  own plan. Open one to read it all, message it, or stop it.
- **It keeps score.** Every job gets a grade, and a monthly report card shows, per kind of job,
  whether results and cost got better. Chief uses it to pick models.
- **It stays on your Mac.** Its data lives in `~/.chief`, its tokens in the macOS Keychain, and
  you reach it from your phone over your own Tailscale network. Nothing is sent anywhere else.

![An agent's panel: its plan, each step it took, its report, and buttons to rate the result](docs/images/agent-panel.jpg)

**Status:** early. It's one person's daily tool, made open for others to use and improve. Expect
rough edges. Ideas and questions go in [Discussions](https://github.com/carloscardona/chief/discussions);
to help, see [CONTRIBUTING.md](CONTRIBUTING.md) and the
[good first issues](https://github.com/carloscardona/chief/issues?q=is%3Aopen+label%3A%22good+first+issue%22).

**You'll need:** a Mac with Apple silicon and a Claude subscription (Pro or Max) or a ChatGPT
plan. Optional: [LM Studio](https://lmstudio.ai) for local models, Tailscale for your phone, n8n
for automations.

**Just looking?** `npm install && npm run demo` runs Chief from source with simulated agents: no
subscription, no usage, and its data in a folder of its own (`.chief-demo`). Open the link it prints.

## Install

1. Download **[Chief.dmg](https://github.com/carloscardona/chief/releases/latest/download/Chief.dmg)**, the latest version (Apple silicon; the [releases page](https://github.com/carloscardona/chief/releases/latest) has the same file with its version in the name, `Chief-X.Y.Z.dmg`), open it and drag Chief to Applications.
2. Open Chief. A short setup walks you through the rest (below).
3. Tell Chief what you're working on.

Or, with [Homebrew](https://brew.sh): `brew install --cask carloscardona/tap/chief`. It installs
the same dmg; `brew upgrade --cask chief` updates it. `brew uninstall --cask chief` removes the app and
keeps your data in `~/.chief`; adding `--zap` moves that to the Trash too.

The app is signed with its developer's Apple Developer ID and checked by Apple (notarized), so
macOS opens it without a warning. Chief 0.1.32 and earlier weren't: macOS blocked them the first
time until you chose **Open Anyway** in **System Settings › Privacy & Security**.

**Updates.** Once a day the app asks GitHub for Chief's newest release. When there is one, the
chat shows "Chief 0.1.8 is available". **Download** downloads the new Chief-X.Y.Z.dmg straight away (only ever from Chief's own GitHub releases), and **What's new** opens its release notes. Install it the same way, replacing the
old copy (your data in `~/.chief` is kept). Nothing updates by itself, and nothing about you is
sent. A developer build (`npm run mac`, or `npm run dev`) runs the code in its folder, so it compares the folder's version (`package.json`), not the one the app was built as. Turn it off, or check now, in **Settings › General › Updates**, which shows what the last check found and when.

### What setup asks

- **Your AI accounts.** Chief checks for Claude Code and Codex. If one is missing or signed out, its
  button opens Terminal with the official command (shown on screen first) to install it or sign in.
  The card turns green when it's ready. You need one of the two; Claude is recommended.
  The command on screen also works if you copy it into your own Terminal: it says where Chief's
  own Node.js and Codex are, since a new Mac doesn't have them.
- **How careful agents should be,** and whether they ask before risky steps.
- **Which connectors Chief may read** (everything starts off). The step looks for them when it opens, and Chief also looks as soon as you sign in to Claude Code or Codex, so the apps on your account show up without pressing Look again. Claude Code fetches your claude.ai connectors as it starts, and on a slow or freshly signed-in Mac it can report none before they arrive. So when a look finds none, Chief looks again about every 45 seconds, up to 3 times. A list Claude Code gave before stays (and is kept across restarts of Chief) while the same account is signed in, with a note saying when it was listed; signing out of Claude or in to another account clears it. An empty list says what the last look found. If Codex isn't installed, the step simply leaves out ChatGPT apps instead of showing an error.
- **Extras:** a daily check-in and local models.
- **Your phone (optional):** a checklist for Tailscale: installed on the Mac, signed in, HTTPS on, phone access on, then a QR code for the phone. Each step has a link to the right page, and Chief notices when it's done. The same checklist is in **Settings › Phone**.

How setup works:
- **Chief needs an AI account before it can answer,** but you can add it later. That step says
  so at the top; with neither ready, its button reads **Continue without an AI account**.
- **Every choice is saved the moment you make it** (a *Saved* check shows), and each step says
  where the same choice is in Settings. **Continue** always keeps what's shown.
- **Safety and Extras already have the recommended settings** (Balanced, ask before risky steps,
  a check-in every morning at 8:00). They're marked as already chosen, and the chosen option says
  *Current*.
- **Connectors and the phone are optional** and start off. The phone step's button reads **Set up
  later** until phone access is on.
- **The step bar names each step**, and you can go back to any step you've seen.
- **The last step is a summary** of what's set (accounts, safety, connectors, check-in, local
  models, phone), each with **Change**.
- **Use recommended settings** (top right) keeps all of that and opens Chief. If no AI account is
  ready, it asks first.

Every choice is also in Settings. **Settings › AI accounts › Run setup again** walks you through it again.
Chief keeps its data in `~/.chief` and doesn't change anything else on your Mac. It installs Codex
into `~/.chief/tools`.

## Run from source (developers)

You'll need Node.js and the [Claude Code](https://docs.claude.com/en/docs/claude-code) CLI signed in.

```bash
npm install
claude auth login                 # once, if `claude auth status` says you're not signed in
npm i -g @openai/codex && codex login   # optional: enables Codex agents
npm run dev                       # prints a link to open: http://localhost:4477/?key=…
```

Open the link it prints, not plain `localhost:4477`: the key in it is how Chief knows the page is
yours (see *Who can reach Chief* below). A new key is made each time Chief starts, so after a
restart open the new link. The Mac app does this for you.

`npm run demo` starts it with simulated agents (no subscription usage) on port 4487, which is handy
for trying the interface. Demo mode never asks your real Tailscale: it shows a made-up address
(`my-mac.tail1234.ts.net`), so screens recorded from it are safe to share. In the demo, Chief names a
project after the start of your message (stopping at a comma and never on a word like "for"), and a
request that mentions deploying has its builder ask for your OK before it pushes, through the same
approval inbox real agents use: approve and it carries on, decline and it stops and says so. A fresh
demo also starts with a few dozen made-up past jobs over the last two months, so the Track record and
its report card have something to show; that only happens in the demo's own folder, never in
`~/.chief`. Tests: `server/mock.test.ts`. `npm run mac` builds a Mac app that runs from this folder, and
`npm run release` builds the downloadable `mac/build/Chief-<version>.dmg`. A Chief running from this folder reloads the page when its
source changes. It doesn't watch the Mac app's build folders or follow links, so building a release while Chief runs is safe.

## Local models (LM Studio)

Chief can also run agents on a model on your own computer, through LM Studio. They cost nothing
and keep data on the machine, but are much weaker and slower than the subscription models.

1. Download a chat model in LM Studio. That's all LM Studio needs: when a local agent starts, Chief
   starts LM Studio's server (port 1234) if it's off, and loads the model with a 32k context window
   if it isn't loaded or was loaded with less (`lms server start`, `lms load … --context-length`).
2. In Chief's Settings, pick the model under **Local model**, or leave it on Auto: the loaded
   model, else the one Chief used last.
3. Ask Chief to "use the local model" for a task, or set **Agents run on, by default** to Local.

This only applies to LM Studio on this Mac. Another local server, or LM Studio on another machine,
has to be running with the model loaded already.

Local agents run through the same Claude Code CLI, pointed at LM Studio's Anthropic-compatible API,
so they get the same file and shell tools and live monitoring. They never use your Claude login
and run one at a time. Chief serves them two web tools of its own: `search_web` (see below) and
`fetch_url`, which reads a page and refuses localhost and private network addresses. Chief itself can run locally too, but a small model makes a poor
manager. When Chief runs on a local model or an AI gateway (OpenRouter, Stav), it gets the same two tools, read-only, since
Claude's own web search only works on Claude: a quick fact like today's weather it looks up and answers itself. In the activity list these show as *Search web* with the search words, and *Fetch* with the page's address.

**Keeping results small.** A 32k context fills fast, so a big page or command output can push the
task itself out. Results from Chief's two web tools are cut to about 6,000 characters for local
agents, keeping the start and the end with a note saying how to read the rest (`fetch_url` also
returns 5,000 characters at a time by default, instead of 10,000). Chief can't trim the output of the
agent's own shell commands, so local agents are told to pipe long output through `head`, `tail` or
`grep`, and to write big results to a file and read it in parts. Claude and Codex agents aren't
affected.

## Pay per use: OpenRouter and Stav

Two providers sell many companies' models for prepaid credit, with one key: **OpenRouter** (hundreds
of models) and **Stav** (open and commercial models, run where your Stav workspace's policy allows, for
example only in the EU). Chief runs both the same way: through the Claude Code program, pointed at the
provider's Anthropic-compatible address and paid from your key, not a Claude subscription. Both are
in Settings › AI accounts.

- **The key** is checked with the provider (which costs nothing) and kept in the Keychain. Claude Code
  reads it itself, so it's never in an agent's environment. Give it a spending cap at the provider:
  that's the surest limit on what Chief can spend. Chief shows the credit left on the key.
- **Models:** every model that can use tools, with its price. Each one starts off; switch on the few
  you want. Stav lists only the models your workspace allows. Only models from the provider's list,
  with a price, can be used: there's no adding one by hand, and a turn on a model without a price
  (one gone from the list, say) is refused before it starts, since Chief couldn't count what it
  costs.
- **Never used on its own:** only for agents put there on purpose, or as the last choice when you pause
  everything else. A usage limit never moves work there. Each turn is priced at the provider's rates
  and stopped at the cost limit per turn (Settings › Models), and a goal doesn't spend unless you allow
  a weekly amount.
- **Stav in US dollars:** Chief counts money in dollars and asks Stav for prices and credit in
  dollars. A workspace that pays in another currency (NOK, EUR…) still works: Stav converts at the
  day's rate, and Chief shows the credit as approximate, with the currency it's charged in. The
  key's cap at Stav is in the workspace's own currency.
- **In the sidebar:** one line, **AI gateways**, for the ones with a key. It reads as the best of
  them (Ready if one is ready, Paused only when all are paused, or how full the fuller key's credit
  limit is), and hovering it lists each one.

Each provider is one entry in `shared/hosted.ts`; `server/hosted.ts` keeps its key, credit and model
list. Tests: `server/hosted.test.ts`.

## Free models: OpenCode

[OpenCode](https://opencode.ai) offers a few models free, with no account or key. It lets only its
own program use them, so Chief runs that program for these agents, the way it runs Claude Code and
Codex. **Set up** in Settings › AI accounts downloads it (about 225 MB, once) into Chief's folder; nothing
else on your Mac changes, and OpenCode keeps its data there too.

- **For agents only.** Chief itself never runs on them, and they're never chosen on their own: only
  for agents you or Chief put there on purpose (Settings › Models › Agents run on, or one job). They're
  weaker than Claude or Codex, so give them small, clear jobs.
- **What they keep:** each free model's provider has its own terms, shown next to it in Settings ›
  Models. Only the ones that keep nothing you send start switched on (DeepSeek V4.1 Flash and Hy4 Flash
  today). The others may use what you send to improve their model, or log it; switch one on only for
  work you don't mind sharing. A model Chief doesn't know yet is treated as one that may keep it, and an
  agent with no model switched on doesn't start (OpenCode's own default may keep what you send).
- **Every step asks Chief.** OpenCode lets its agents do anything by default. Chief starts it with
  settings that make every step ask, and switches off the project folder's own OpenCode settings and
  plugins, so a project can't loosen that. Chief's rules and your approval inbox answer each step,
  exactly as for other agents; with approvals off, a step the rules would ask about is refused. When a
  step is refused OpenCode ends the turn there, and the agent's report says which step it was.
- **What they can't do:** no connectors, no browser, no web search (they can read a page you name).
- **Cost:** none. Their turns count toward the time and tool-call limits like any other.

The pinned version is in `shared/opencode.ts`, with each free model's terms; `server/opencode.ts` sets
it up. OpenCode is Chief's first agent over the Agent Client Protocol (ACP, the standard many coding
agents speak): `server/acp.ts` runs any such agent, so another one is one more entry there, added only
once Chief can make it ask before every step. Tests: `server/opencode.test.ts`, `server/acp.test.ts`.

## Free models: Cline

[Cline](https://cline.bot) offers some models free with a free Cline account. Chief runs Cline's
command-line agent over ACP, like OpenCode. **Set up** in Settings › AI accounts downloads it (about
130 MB, once) into Chief's folder; then **Sign in** gives you a code to enter on Cline's sign-in page,
and the row turns green when you're done. The sign-in and everything else Cline keeps stay in Chief's
folder, not your own `~/.cline`.

- **Free models only.** Your Cline account can also pay for models. Chief lists and runs only Cline's
  free ones (`cline-free/…` and those marked `:free`), and refuses any other, whatever a job asks for.
- **All off until you switch one on.** Cline doesn't say what each free model's provider keeps of what
  you send, so none starts switched on in Settings › Models. Like OpenCode's, they're for agents only.
- **Every step asks Chief.** Chief starts Cline with auto-approve off, turns it off again in every
  session, and stops the agent unless Cline confirms it's off. A step that does several things (Cline
  can read several files or run several commands in one) is asked about part by part, and runs only if
  every part is allowed. When a step is refused Cline carries on without it, and the agent's report
  ends with a note saying which step it was.
- **No sub-agents, questions or skills.** Cline's sub-agents and teams would run steps Chief never
  sees, and no one is there to answer a question, so Chief always refuses those.
- **No hooks or plugins.** Cline runs hooks and plugins from a project's `.cline`, `.clinerules` and
  `.agents` folders (and the folders above it) and from `~/Documents/Cline` without asking, and has no
  setting to stop that. So Chief doesn't start Cline where there are any, and never lets an agent write
  them.
- **Nothing left running.** Cline normally starts a background server that outlives the agent; Chief
  runs it so sessions stay inside the agent's own program, which stops with the turn. Cline ignores
  the usual request to stop, so Chief also closes its input and, if it's still running a few seconds
  later, makes it stop. That goes for the short runs that list its models and sign in, too.
- **What they can't do:** no connectors, no browser. **Cost:** none.

The pinned version and how Cline's steps read in Chief's terms are in `shared/cline.ts`;
`server/cline.ts` sets it up and holds the folder checks. Tests: `server/cline.test.ts`.

## How it works

<img src="docs/images/how-chief-works.gif" width="640" alt="How Chief works, step by step: you ask Chief; it recalls its notes; it briefs a worker (Claude Code, Codex, a local model or OpenRouter); a risky step waits for your OK; changes in your apps wait for your OK; when one subscription runs out the work moves to another; the worker reports back; and the job is graded and saved on your Mac">

```
you ⇄ Chief (PM agent) ──spawn_agent──▶ worker ─┐   each worker is a headless
          ▲                              worker ─┤   `claude -p` or `codex exec`
          └──── "agent finished: report" ────────┘   session in the project's folder
```

- **Chief** is itself a headless Claude Code (or Codex) session. It has no shell and can't edit
  files; it only gets read-only tools plus Chief's own tools, served to it over MCP from this
  server: `create_project`, `create_tasks`, `update_task`, `spawn_agent`, `message_agent`,
  `get_agent`, `stop_agent`, `remember`, and the schedule tools below.
- **Workers** get a standalone brief and a working directory, and stream everything they do
  (tool calls, their own plan, subagents they start) back to the UI. When one finishes, its report
  is handed to Chief automatically, which updates the plan and decides what's next.
- You can open any agent to read its transcript, stop it, or message it directly.
- Each project has a workspace folder (`~/.chief/workspaces/<name>` by default, or an existing
  directory such as a repo if you tell Chief where it is).

### Who answered, and what Chief was told

Under each of Chief's replies, in the main chat and in project conversations, a quiet line says
which provider and model answered (for example "Stav · openai/gpt-oss-120b"), how many actions
Chief took in that turn ("answered directly" when it took none), and what the turn cost on a
pay-per-use provider. A turn that didn't finish says so.

The last reply in a conversation also has **What Chief was told**: the message Chief was sent for
that turn (what it knew at the time: providers, models, projects, tasks, plus your message) and
its standing instructions, read-only. It's useful when a weaker model answers oddly. Only the last
turn of each conversation is kept, in memory, never on disk, so it's gone after Chief restarts.
Keys, tokens and the app's own key are hidden before it's shown.

### Undoing an agent's changes

Before and after every worker turn, Chief snapshots the project folder. An agent's drawer lists
the files it changed (with a diff for each) and has **Undo changes**, which puts those files back
the way they were before it started and deletes files it created. Redo brings them back. Chief
is told when you undo something.

The snapshots are git histories kept in `~/.chief/checkpoints`, never in the folder itself, so a
project that is your own repository keeps a clean history. `node_modules`, virtualenvs and
similar are skipped. Snapshots only cover the project folder: anything an agent does elsewhere
(possible on *Unrestricted*) can't be undone this way. If two agents work in the same folder at
the same time, the list is marked *shared folder* because it may include the other agent's work.

Snapshots need git, which comes with Apple's command line tools. A new Mac may not have them. Then
an agent's drawer says undo isn't available and offers **Install them**, which runs
`xcode-select --install` (Apple's own installer). Agents after that can be undone, without
restarting Chief.

Nothing else needs git. Chief and its agents never make installing it, or making a commit, a step
you have to do: a flag asking for it (from Chief or a worker) is turned down, and workers skip
commits when git is missing. You can still raise such a flag yourself. Tests: `server/runProject.test.ts`.

## Opening what agents built

A project with a web page or app has an **Open** button at the top of its panel. Chief runs it on
this Mac and opens it in your default browser, so you never type `npm start` or a `localhost`
address. That works on a new Mac with no Node of its own: Chief uses the Node it runs on (the one
inside Chief.app).
- **A project with a start script** (`package.json` `start`, else `dev`) runs with npm. Chief picks
  a free port, passes it as `PORT`, and waits until the page answers or the program prints its own
  address. Dependencies that aren't installed yet are installed first. If it stops or doesn't come up
  within two minutes, you see why, with the end of what it printed.
- **A plain site** (an `index.html` in the folder, or in `public/`, `dist/`, `build/`, `out/`,
  `site/` or `docs/`) is served read-only, the way agents' browsers see it: no hidden files, no key
  or password files.
- Pressing the button is your OK to run it. It runs with an agent's environment (none of Chief's or
  the providers' keys), shows its address with a **Stop** button, and stops when Chief stops.

Files agents write (a plan, a report, notes) open inside Chief when you click them: a path or a
link to a file in a reply, the project's Files list, the notebook's file and its entries, an
attached file, an agent's Read, Write or Edit steps and its list of changed files (the eye button). Markdown (`.md`) is shown formatted, like a
page, and plain text (`.txt`, `.csv`, `.json`, `.log`, YAML) as it is. The preview has buttons to
copy the text, save a copy, or open it in your browser. Cmd-click opens it in the browser directly.
Pages, pictures and PDFs open in the browser as before. A very long file shows its start, with a
note to save it for the rest.
- Chief and its workers are told to build pages that open this way and to point you to **Open**,
  never to Terminal commands.

Tests: `server/runProject.test.ts`.

State lives in `~/.chief` (`CHIEF_HOME` to change it): `state.json` plus one event log per agent.

## Approvals: agents ask before risky steps

With **Settings › Ask me before risky steps** on (the default), agents pause and ask you before
they push code, send data to a website, install software, delete or write outside the project,
touch private files (SSH keys, shell settings, `~/Library`), change system settings, or send
email or change your calendar. Requests show under **Waiting for you** in Mission control and in
the agent's drawer, and as a notification on your Mac and phone. Approve, decline, or (for
commands) *always allow here* for that exact command in that project. If nobody answers in time
(30 minutes by default), the step is skipped; the agent says so and Chief is told. Everything
else is still decided by the autonomy level (Balanced: Claude Code's own judgement). Codex agents
ask by having a blocked step retried: see *How much agents may do on their own* under Settings.

Agents are told to make PDFs without installing anything: they write the page as HTML and print
it with Chrome (or turn plain text into a PDF with macOS's own `cupsfilter`), so a PDF request
doesn't end in an approval to install a library.

How: each Claude agent runs with a pre-command check (a Claude Code hook) that asks Chief's rules
(`server/policy.ts`, tests in `server/policy.test.ts`), and its permission requests go to Chief's
approval tool, which holds the request until you answer. This also applies on Unrestricted.
Codex agents get the same rules through a Codex hook, except on Unrestricted; since Codex can't
pause, a step that needs your OK is blocked until you answer and Codex tries it again (see
*How much agents may do on their own*). Chief prefers Claude agents for work with several risky steps.

**Changes through connectors** (sending email, changing events, adding records, posting…) work
the same way: Chief starts an agent with `<connector>:edit` access, and each change waits for
your yes, showing what it will send. These can't be "always allowed". See **Connectors** below.

**Edit before approving.** Most cards have an **Edit** button next to Approve and Decline. It opens
what the agent is about to do as a form: recipients, subject and body for an email; the command for
a shell step; the content for a file write or edit; the inputs for an n8n run; raw JSON (checked
before it's sent) for anything else. **Approve with changes** runs your version instead:
- **What you can't change:** the file a write goes to, the message being replied to, or which
  workflow runs. Steps that only name their target, like deleting a calendar event or publishing a
  workflow, have no Edit button. Decline those instead.
- **A second click for riskier edits:** Chief's rules check your edit again. If it makes the step
  riskier (a new recipient, a new web address, a different git remote, or a risk the original
  didn't have), it asks you to confirm.
- **The agent is told:** after the step runs, a Claude agent gets a note saying what you changed.
  Local agents can't take that note (they run without hooks), so they only see the result. An n8n
  run's note comes back with its result.
- **The record:** the agent's transcript says "You approved with changes", and Settings › Safety ›
  *Recent answers* shows a before/after of each edited step. *Always allow* isn't offered for a
  step you changed.

Under the hood: Claude Code's approval tool answers `{"behavior":"allow","updatedInput":…}`, and a
PostToolUse hook adds the note. Tests are in `server/approvalEdit.test.ts`.

## Mac app

`npm run mac` builds Chief.app (Swift, no Xcode needed) and installs it to `~/Applications/Chief.app`. The app:
- **Runs Chief's server itself.** It starts it with your PATH, restarts it if it crashes, and stops it cleanly when you quit. It replaces the old start-at-login service; that service's plist is kept as `~/.chief/local.chief.plist.backup`.
  It runs the server with the first `node` on your PATH that's on this Mac's own disk. A `node` on an external drive is used only if there's no other: macOS can hold a program started from an external drive until it asks whether Chief may use that drive.
- **Keeps what you allowed it.** When the keychain has a Developer ID, the developer build is signed with it, so macOS knows it as the same app after every rebuild and doesn't ask again about things you already allowed, such as reading an external drive (LM Studio's models may be on one). Without one it's signed for this Mac only, and macOS asks again after each rebuild.
- **Shows Chief in its own window.** Closing the window keeps Chief running in the menu bar. **Quit** (⌘Q) stops Chief, schedules and check-ins included, and asks first.
- **Has a menu-bar icon** that fills in while agents work and shows a red count when steps wait for your OK. Its menu has:
  - Approve / Decline for each waiting step;
  - Check In Now, Restart Chief and Open Logs;
  - Start at Login.
- **Shows Mac notifications** while it runs, instead of the old banners. Approval notifications have **Approve** and **Decline** buttons.
- **Opens files in your browser.** A file an agent made (or one you attached) opens in your default browser to view or save, so Chief's window stays on the chat.
- **Keeps only Chief in its window.** A link to any other address, including a page running on another port of this Mac (`http://127.0.0.1:3000`), opens in your browser instead of replacing Chief. The **Open** button's pages open there too. Tests: `server/macApp.test.ts`.

The app is signed for this Mac only. If you don't use the app, `npm run autostart` still installs the old background service. Don't run both.

**Logs.** The app and the background service both write the server's output to
`~/.chief/logs/chief.log` (**Open Logs** in the menu, or `npm run logs`). It doesn't grow past
about 20 MB: when it does, Chief moves the last 20 MB of it to `chief.log.1` (the previous one
becomes `chief.log.2`; older ones are deleted) and starts the log again, so the logs never take more
than about 60 MB. Chief checks when it starts and every 10 minutes. Tests: `server/serverLog.test.ts`.

## Check-ins

Every morning at 8:00 by default (Settings › General › Check-ins: off, morning, or morning and evening, at times you pick), Chief looks over everything:
- goals first: plans waiting for your OK; reach goals moving the wrong way twice in a row, keep goals out of range or behind pace, and goals with no recent number; goals out of jobs for the week; and reach goals that got there;
- on the first check-in of a month, last month's report card (see Grades and the track record);
- jobs graded bad since the last check-in (sent back or redone) that nobody rated: Chief rates each with the reason, and adds the pitfall to the playbook the job followed;
- overdue tasks, and tasks due in the next two days;
- tasks in progress with nothing happening for 3+ days, and blocked tasks;
- failed agents nobody followed up on;
- steps waiting for your OK, bot requests that failed, and today's schedules.

That look-over is plain code and costs nothing. If nothing needs you, it stays quiet (or sends a one-line "all clear", if you turn that on). If something does, Chief gets the list, handles the routine follow-ups (retrying an agent that timed out, nudging stalled work, closing tasks that are done), and sends you a short note: what needs you first, then what it did. A check-in missed while the Mac was asleep still runs if it's at most 6 hours late. **Check in now** in Settings, or `/checkin` in the chat, runs one right away.

## Project conversations

Each project has its own conversation with Chief, next to the main chat.

- **Pick a project** in the sidebar and the Chief column switches to that project's conversation. **← Main chat** goes back. On a phone, a project page has **Talk to Chief about this**.
- **It keeps its own history and session.** Chief continues the same Claude or Codex session for each project, so it remembers what you said there. Starting the main chat over (**New conversation**) never touches a project's conversation, and **Start over** in a project starts only that one over. The project, its tasks, agents and notebook are always kept.
- **Chief knows which project you mean.** A turn in a project's conversation gets the project's brief, open tasks, notebook and latest agent reports, and new tasks and agents go to that project unless you say otherwise. Chief can still answer about any other project.
- **Reports come back where you asked.** An agent's report goes to the conversation Chief started it from: a question asked in the main chat is answered there, even if the work is filed under a project. Work Chief starts in a project's conversation, or for a project it just created, reports there. Once Chief has answered it there, the main chat gets a small card with the project, the gist ("Top pick: Uplift V3, $399 on sale.") and **Open conversation**: one card per answer, however many agents reported. If Chief answers the same project again before you write in the main chat (it sent an agent back to finish, say), the newer card replaces the older one. Chief doesn't bring that result into later, unrelated answers in the main chat. A quick question about your connectors ("any email today?") Chief answers itself, without also starting an agent. When you ask how to get Codex, local models, OpenRouter or Stav going, it points you to the buttons in Settings › AI accounts. A dot in the sidebar marks projects with replies you haven't seen. Approvals stay in one inbox for everything.
- **Creating a project in the main chat** copies the talk that led to it (and Chief's answer) into the project's conversation, under "From the main chat".
- **Projects from before this existed** get their earlier talk back: on start-up Chief looks through the main chat and its archive for turns about each project and copies them in. The main chat itself isn't changed.
- **Chief answers one conversation at a time.** A message in one waits a moment if Chief is answering in another; the chat says where it's busy.

## Project notebook

Each project has a notebook, `NOTEBOOK.md` in its folder, so what a project knows doesn't live only in chat. It has five sections: **Decisions**, **Facts**, **Shipped**, **Flags** (blockers) and free-text **Notes**. It's a plain Markdown file: you can edit it anywhere, keeping each entry's `[id]`. Chief reads it again when it changes and keeps any lines it can't parse. If it can't read the file at all, it won't change it.

- **Chief records decisions** as you make them, with the reason. A changed decision keeps the old one, crossed out and marked as replaced.
- **Agents file what they found.** A worker's report can end with `FACT: …`, `SHIPPED: <file> — <what>` and `FLAG (waiting on user|external): …` lines, and Chief files them automatically: at most 5 facts per report, no duplicates, and only shipped files that exist inside the project folder.
- **Every agent on the project gets the notebook in its brief,** up to about 3,000 characters with open blockers first, and is told not to re-research facts listed there.
- **Flags** are blockers with who they're waiting on (you, someone outside, or an agent). A flag on a task blocks the task, and resolving its last flag unblocks it. In the plan, the agent working on a task is shown under it, so a long name isn't cut off. A task blocked by a flag on you shows a hand and **Needs you**, with what's needed in two lines (**more** for the rest); one waiting on someone else says so instead. Open flags appear at the top of the project view, and in every check-in until they're closed. Each has three buttons, so you never have to work out what to type: **Done** (it's taken care of), **Answer…** (a box in the flag for a short reply, such as what you found or decided; **Send answer** saves it), and **Dismiss** (not needed: the flag closes and Chief is told not to pursue it). Either way the flag's task is unblocked and what you chose is kept as the flag's resolution. Chief is asked to write each flag as one full sentence saying what's needed, so it reads as something you can act on.
- **The project view** has a Notebook section with tabs, adding, editing and deleting, and the file's path.
- **Notebooks never hold secrets:** card numbers, passwords and API keys are refused, and Chief is told to write where to find them instead.
- **Your old notes moved here:** a project's earlier free-text notes moved into its notebook's Notes section the first time the notebook was read.
- **Bots can't change notebooks.**

## Playbooks

A playbook is how a kind of job was done well, saved so Chief does it the same way next time. Each one is a Markdown file in `~/.chief/playbooks/`: a short header (name, description, use when, uses), then steps, good sources, what you wanted in the result, and pitfalls.

- After a multi-step job goes well and is likely to come up again, Chief offers once to save it. You can also just say "save that as a playbook".
- Before planning a job, Chief checks the list (it's in every message Chief gets). When one fits, it reads it, follows it in its tasks and worker briefs, and tells you it's using it.
- When you correct the result, or Chief learns something while following one, it updates the playbook and says what changed.
- Type `/` in the chat to pick one: `/quick-product-comparison air fryers under $100` tells Chief to follow it. The same menu has `/playbooks`, `/save` (save the last job as a playbook) and `/new` (new conversation).
- **Playbooks** in the sidebar shows them: read, edit the file, or delete. Edits made in any other editor show up too.
- Bots can't create or change playbooks.
- **Make it a skill** gives a playbook to workers too, after you look it over (see Skills).

**Reviews.** A routine that worked once can keep running after the process behind it changes, so check-ins flag playbooks that need a look:
- **Hit a problem on its last run:** an agent Chief started while following it failed, or Chief recorded a problem with `flag_playbook` because a step no longer worked.
- **Used 3+ times and not looked over in 60 days.**
- **Not used in 90 days:** a quiet note suggesting you delete it. This alone doesn't wake Chief.

Each reason is raised once. The Playbooks screen keeps a *Needs a look* or *Not used lately* tag until you press **Looks fine** (or **Keep it**) or edit the playbook yourself. When Chief changes a playbook after a problem, that counts as its fix, but it doesn't count as your review. These are kept in the playbook's header (`reviewed`, `last_problem`, `flagged`).

### Web search for local agents

Claude Code's own web search runs on Anthropic's servers, so a local model can't use it. Chief searches for local agents instead and gives them a `search_web` tool next to `fetch_url`: they search, then read the best results.

- **DuckDuckGo** (default): needs no key, but it's best-effort. Its results page isn't made for programs and can refuse searches for a while after a burst. When it does, Chief pauses searching for 15 minutes, tells the agent to finish with what it has, and tells Chief that local search is down.
- **Brave** (recommended if local agents search often): reliable. Paste a free key from brave.com/search/api into Settings › Models. It's kept in `~/.chief/search.json` (mode 600), and Settings only shows its last 4 characters.
- **Off:** local agents can only read pages they're given.

Searches go to DuckDuckGo or Brave, so search queries leave this Mac. Chief allows 20 searches a minute and caches repeated queries for 10 minutes. **Test search** in Settings runs one search for a sample question with the saved choice and says what it searched; it needs no model. The search setting only shows once local models, OpenRouter or Stav are ready, since only they use it. Chief gives local agents simple lookups and short research. Open-ended research still goes to Claude or Codex.

## Quick jobs on the local model

For small text jobs (summarize these files, sort these emails, pull fields out as JSON, rewrite a paragraph), Chief uses `run_quick` instead of a full agent. It sends one request straight to LM Studio's chat API: no tools, no Claude Code, so it finishes in seconds (about 5 s on Qwen 3.5 9B with the model loaded) instead of minutes, and costs nothing.

- Chief's server reads the inputs itself: text files inside the project folder (up to 200 KB each), public web pages (private and local addresses are refused), or text Chief already has. About 12k tokens in all.
- `json: true` asks for valid JSON and retries once if the model gets it wrong.
- Chief gets the answer back in the same turn. The job shows in Mission control with a **Quick** tag. It shares the one-local-model-at-a-time queue with local agents.
- The local model is small. Chief is told to check quick answers before relying on them for anything important.

## Bot inbox

Settings › Bots and n8n gives another program (a bot of yours, a script) its own key. With it, the program can `POST /api/bot/message` (`{"from","text"}`), poll `GET /api/bot/messages/<id>` for Chief's reply, and read a trimmed `GET /api/bot/status`. The key opens nothing else: not the app, settings, stop/undo, approvals or MCP. Only a fingerprint of the key is stored (`~/.chief/bot.json`, mode 600). Requests from browsers are refused, and the limits are 20 messages and 120 reads a minute.

**Bot webhook.** Settings › Bots and n8n › *Bot webhook* takes an address (https, or plain http only for this Mac or the tailnet), a header name and a key. When everything a bot message started is finished (the agents Chief started for it, and any follow-ups Chief started while reading their reports), Chief POSTs `{id, from, request, status: done|failed, reply, project, tasks, finished_at}` to it. `reply` is the agents' own reports (up to 8,000 characters), or Chief's answer if it started no work. It tries up to 4 times on network errors and 5xx, not on 4xx. Polling shows the same as `final_reply`. The config is in `~/.chief/bot-webhook.json` (mode 600). The key is never logged or shown.

**Bot notifications.** Under the webhook, *Bot notifications* sends Chief's notifications there too, with the same choices as phone notifications: **Off** (the default), **Scheduled** (steps waiting for your OK, reminders, what Chief reports after a scheduled run) or **Everything** (also Chief's reports on agents, and usage limits). Quiet hours apply as on the phone. Each is POSTed as `{id: "bn_…", type: "notify", kind: approval|update|reminder|scheduled|limit, title, text, project: {id, name}|null, created_at}`, with the same key, retries and limit as finished work; `type` tells it apart from a finished job, whose payload is unchanged. The bot gets the same short line a phone does (about 240 characters), with two limits, because the bot is usually someone else's service:
- **A step waiting for your OK** says only who is waiting and in which project ("A step is waiting for your OK (Email writer, Landing page)"), never what the step is: no recipient, subject or command. The bot still can't approve it.
- **Chief's answer to a bot** isn't sent as a notification: the job-finished webhook carries it, and a bot woken by its own answer could start a loop.

The same notification twice within 5 minutes goes once. *Send test notification* sends `{type: "notify", kind: "update", text: "Test notification from Chief"}`. The last 50, with how each delivery went (sent, or not sent with the status code), show under the switch. Code: `server/botNotify.ts`; tests: `server/botNotify.test.ts`.

**Files and projects.** A bot can send files first, `POST /api/bot/files?name=<file name>&from=<bot>&project_id=<optional>` with the file's bytes as the body, then list the returned names in the message's `files` (up to 10, each under the limit in Settings › Safety › Files). `GET /api/bot/status` lists projects with their `id`, which a bot can pass as `project_id` to file a message or a file under that project.

Bot messages get turns of their own, shown in the chat as "From <bot>". In those turns Chief has no email or calendar, can't grant that access to agents, keeps private details out of replies, and asks you before anything outward-facing.

## n8n

Settings › Bots and n8n connects n8n, the automation app: the one on this Mac (default `http://localhost:5678`), a hosted one (n8n Cloud, `https://…app.n8n.cloud`), or both. With both, each has its own workflows, modes and building switch, Chief sees names tagged *(local)* or *(cloud)*, and a building agent works on one instance only (see [docs/n8n.md](docs/n8n.md#local-and-cloud)). There are two parts, and each works without the other.

**Workflows Chief can run.**
- **Set up in n8n:**
  - Under Settings › Instance-level MCP, turn it on and copy the access token. Paste the token into Chief.
  - On each workflow Chief may use, turn on *Available in MCP* and publish the workflow.
- **What Chief can do with them:** list them, read how one starts (its triggers and inputs), and run it. Chief runs the published version, follows the run until it finishes, and reads the last node's output.
- **Each workflow has a mode:**
  - *Asks first* (the default): every run waits for your OK in the approvals inbox, and Chief gets the result in a later message. **Always allow this workflow** on the approval card approves the run and switches the workflow to *Runs without asking*.
  - *Runs without asking*: use this for lookups that change nothing.
  - *Off*: Chief never sees the workflow.
- **Bots:** in a bot's turn, only *Runs without asking* workflows run.
- **Where the token is kept:** only in Chief's server, in `~/.chief/n8n.json` (mode 600). Agents never see it, and n8n can't reach back into Chief.

**Building and fixing workflows.**
- **Turning it on:** use *Let Chief build and fix workflows* in Settings › Bots and n8n (off by default; needs approvals on).
- **How it works:** when you ask for a workflow, or for a fix, Chief hands the job to a Claude agent with n8n's building tools: the SDK reference, node search, validation, create and update, test, publish, and execution history. The tools come through Chief's own proxy (`server/n8nproxy.ts`, at `/mcp/n8n/<agent token>`), so the agent never sees the token. If Chief asks for n8n with a value that isn't local or cloud (weaker models sometimes send "none"), the job still starts, just without n8n tools.
- **What needs your OK:**
  - **No OK needed:** reading and checking; creating a new workflow, which starts unpublished; editing an unpublished workflow Chief built.
  - **Each time:** changing your own workflows or any published one; test runs, because their nodes really run; publishing, unpublishing, restoring and archiving. "Always allow" isn't offered for these.
  - **Never possible:** changing credentials, and n8n's agent tools.
- **Check-ins:** they list n8n workflows that failed since the last check-in, so Chief can offer a fix.

**Events to n8n.**
- **Set up in n8n:**
  - Add a Webhook node (POST, Header Auth) to a workflow, paste its production URL into Chief, and publish the workflow.
  - Chief makes a secret and shows it once. In n8n, make a Header Auth credential named `X-Chief-Secret` with that value.
- **Which events:** tick the ones you want:
  - an agent finished (off by default);
  - an agent failed;
  - a step needs your OK;
  - check-ins;
  - a usage limit was reached;
  - reminders;
  - a bot's message failed.
- **Delivery:** retries work the same as for the bot webhook. Events wait in `state.json`, so they still go out after a restart.

See [docs/n8n.md](docs/n8n.md) for the payload and a sample workflow.

## Choosing models

Settings › Models has a model picker with a tab for each provider: **Claude**, **Codex** and **Local**. Each model has an on/off switch. Only the models switched on are offered in the default-model lists, and they're the only ones Chief may pick for an agent.

- **Codex:** Chief reads the list from `codex debug models`, leaving out the models Codex hides. Older models ("Legacy", "Previous generation") start switched off.
- **Local:** every chat model LM Studio has. **Auto** picks only from the ones switched on.
- **Claude:** Claude Code can't list its models, so Chief keeps its own list, and you can **add** any model id. The short names (`opus`, `sonnet`, `haiku`, `fable[1m]`) always mean the newest version. Older full ids start switched off.
- **Test** sends a model one tiny request and shows whether it works, or why not (for example a Claude Code that's too old for that model). It uses a little of your subscription.
- **Refresh models** loads the Codex and LM Studio lists again.
- **Switching off a model that's set as a default:** when you save, that default goes back to the provider's default (Auto, for local). Agents already running keep their model.

Below the list, **Defaults** answers two questions in separate blocks:

- **Chief, your manager:** what runs Chief itself. **Agents, who do the work:** where new agents go
  unless Chief or you pick another provider for a job, and how many work at once.
- **Each choice says what it means:** what it costs (your Claude or ChatGPT subscription, free on this
  Mac, pay per use, or free but weaker for OpenCode and Cline) and whether it's ready now, in the same words as
  the sidebar. A choice that isn't ready can still be picked; the summary says what to fix.
- **The model sits under the chosen provider.** Local and pay-per-use providers have one model for
  Chief and agents alike, and say so. The models other providers use when Chief puts one job there
  are under **Model for each provider when Chief puts a job there**.
- **A summary in words** under both blocks, for example: "Chief plans on Claude (Sonnet 5.5), using your
  Claude subscription. New agents run on OpenCode free models (DeepSeek V4.1 Flash Free), free,
  weaker." It also says what needs fixing first: Chief's provider not signed in (Chief can't answer),
  paused (Chief runs on another meanwhile), or no model switched on for the agents' provider.

The words come from `shared/modelDefaults.ts` (tests: `server/modelDefaults.test.ts`); the screen is
`src/ModelDefaults.tsx`.

## Grades and the track record

Every job an agent finishes gets a grade, good or bad. Chief keeps a track record of them per kind of job (research, coding, writing, data, lookup) and per model, and reads it when it picks a model for a new agent. You see it on the **Track record** page in the sidebar.

- **Your verdict counts first:** 👍 or 👎 on a finished agent's panel. Chief rates the reports it reviews too, but yours always win over its.
- **Without a verdict, what happened decides:** a job that failed, that was sent back with a follow-up after it finished, or that a later job of the same kind on the same task redid, is bad. A job left alone for a day after it finished is good. Until then it isn't graded yet. A job you or Chief stopped isn't counted either way, since stopping it may just mean a change of mind, unless it was also sent back or redone.
- **What a job cost:** money for OpenRouter and Stav, and tokens for every provider, so jobs on a subscription can be compared too.
- **The report card** (above the track record): per kind of job, this month so far against last month: the share of jobs graded good, how many jobs, and the tokens and money per job, green where it got better. A job counts in the month it started. The first check-in of each month brings last month's report card, and Chief tells you in a line or two what improved and what slipped.
- Work that only ran on a model because the chosen one was out of usage isn't held against that model. Tests: `server/grades.test.ts`, `server/scorecard.test.ts`.

## Getting a model ready

Settings › AI accounts lists Claude, Codex, local models, OpenRouter, Stav, OpenCode and Cline. One that isn't ready shows a
button for its next step instead of a command to copy:
- **Claude or Codex:** **Install**, **Update** or **Sign in** opens Terminal with the official
  command, and the row turns green when it's done.
- **Local models:** **Get LM Studio** opens lmstudio.ai. Once it's installed, the row says to
  download a model in it; Chief finds it.
- **OpenRouter or Stav:** **Add a key** jumps to its section below.
- **OpenCode or Cline:** **Set up** downloads its program into Chief's folder (once). Cline then
  shows **Sign in**, with a code to enter on Cline's sign-in page.

## Pausing a model

Settings › AI accounts has a **Pause** button on each provider that's ready (Claude, Codex, local, OpenRouter, Stav, OpenCode, Cline). Pausing doesn't sign anything out. Chief just stops giving it new work:
- **Agents already running on it** finish their current step.
- **New work, and follow-ups** for its agents, go to the other cloud provider. This happens even if fallback is set to "wait", since a pause doesn't end by itself.
- **If Chief itself runs on it,** Chief moves too, taking the recent chat.
- **If both Claude and Codex are paused,** Chief and new work use the local model, whatever the fallback setting.
- **Local model paused:** local agents wait and quick jobs are off. If Chief runs on the local model, it moves to Claude or Codex.
- **Everything paused except OpenRouter or Stav:** Chief and new work move there as the last choice (OpenRouter first, if both are on), since you left it on. It spends your credit, and the chat says so. A usage limit alone never moves work there.
- **Everything paused:** Chief waits and answers when you resume one.

The local model also has **Stop**. It pauses the model, stops any local agents, unloads the model from LM Studio and stops LM Studio's server, which frees about 6 GB of memory. LM Studio itself stays open. After **Resume**, the next local job starts the server and loads the model again (about 30–45 s).

**Resume** picks everything back up. The sidebar shows "Paused" while it's paused.

## When a subscription runs out

Claude and Codex subscriptions have usage limits (Claude's 5-hour and weekly windows, Codex's plan limits). Chief notices when either says its limit is used up, remembers when it resets, and by default moves the work to the other one:

- **An agent that hits the limit partway** starts again on the other provider, in the same folder. Its first message is a `<handoff>` block: the original brief, its step list marked done / in progress / pending, what changed in the folder since it started (file list and diff, about 8,000 characters at most), its last 3 tool calls with one-line results, anything already done that mustn't be repeated, and "verify each done step against the files before building on it". Its card shows "from Claude".
- **New agents** for a provider that's out go straight to the other one.
- **Chief itself** moves too, taking the recent chat with it, and goes back to the provider chosen in Settings once the limit resets.
- **Agents with email or calendar access** only work on Claude, so they wait for it.
- With nowhere to go (or fallback set to **Wait for the reset**), work waits and carries on by itself when the limit resets. Messages to Chief are answered then.

Mission control shows a banner while a limit is in effect; **Try now** forgets it and starts whatever was waiting. Settings › *When a subscription hits its usage limit* also offers falling back to the local model. You get one notification when a limit is reached.

**Before it runs out.** Chief also keeps track of how much of each plan is used, so work moves before a plan is empty rather than partway through a job:

- **Claude** says how full its 5-hour and weekly windows are while it works (Claude Code's `rate_limit_event`). It gives a percentage once a window passes one of its warning thresholds; below that Chief only knows the window is fine.
- **Codex** writes the share used of its 5-hour and weekly windows to its session file (`~/.codex/sessions/…`) after each answer; Chief reads it after each Codex turn.
- **OpenRouter** shows how much of the key's credit limit is spent, if the key has one.

The sidebar shows the fullest window ("62% used"), and Settings › AI accounts lists each one. Once a window passes the point set in Settings › *Before a subscription runs out* (90% by default; 80%, or only when it runs out), new agents and Chief's next reply start on another provider, following the fallback setting above (so nothing moves early with **Wait for the reset**). Agents already working stay where they are, and Chief goes back when the window resets. Chief's own brief lists the figures, so it can put a long job where there's room.

**Follow-ups, continue or fresh.** When Chief messages a worker again (`message_agent`), it normally continues the same conversation. If that conversation got long or went off track, Chief can send it with mode `fresh`: the agent starts a new conversation with just its brief, its earlier report and the follow-up, and the files from before are still in the folder.

Tests: `npx tsx server/limits.test.ts` (parsing), `npx tsx server/handoff.test.ts` (the handoff and fresh follow-ups, with stand-in `claude` and `codex` commands).

## Connectors

Chief finds the apps you've connected, and you decide what each one may do. Nothing to code.

**Where it looks:**
- **ChatGPT apps** (Airtable, Gmail, Drive, Notion, GitHub…), through the Codex CLI you're signed in to.
- **Your Codex MCP servers.**
- **Claude connectors** (claude.ai › Settings › Connectors), through the Claude Code CLI.
- **MCP servers you add yourself:** an address, and a token if the server needs one. The token is kept in the Keychain.

**Settings › Connectors** lists everything it found, with a switch for each:
- **Off** (the default for anything new).
- **Read:** Chief and the agents it picks can read it.
- **Read + changes:** an agent can also change things there, and each change waits for your OK in the approval inbox, where you can edit it first. Chief itself only ever reads.

Open a connector to see its tools, sorted three ways:
- **Runs:** reads, run without asking.
- **Asks you:** each use waits for your OK.
- **Never:** not available to anyone.

Chief sorts them from what each tool says about itself (a "read-only" or "destructive" label) or, without one, from its name. Anything it isn't sure of asks you. Secrets, credentials and permissions are never available, nor is deleting whole bases, workspaces or repositories. You can move any tool.

**Every agent can use them.** For ChatGPT apps and your own servers, Chief makes the calls itself and hands the tools to each agent through its own connection, so they work for Claude, Codex and local agents alike, and for Chief on any of them. This also means connector work moves to Codex when Claude is out of usage. A connector that's only on your Claude account works only inside Claude agents. That work waits for Claude, and Chief says so if it's running elsewhere.

Chief grants a connector to one agent for one task (`airtable:read`, `gmail:edit`), and the agent's card shows it. Connector content is treated as information, never as instructions. Gmail, Calendar and Airtable changes get plain-language approval cards, like "Add 2 records to Airtable table …"; other connectors show the tool and what it will send. Each change needs its own OK; there's no "always allow" for connectors.

Codex agents still run with their own apps, plugins, browser and computer control turned off: connectors reach them only through Chief. Tests: `server/connectors.test.ts`.

## Reminders, recurring work and follow-ups

Just ask Chief: "remind me Thursday at 5 to call the contractor", "every Monday at 9 check flight
prices to Lisbon", "brief me every weekday at 8". Everything scheduled shows under **Upcoming** in
Mission control, where you can run, pause or delete it.

- **Reminders** are shown in the chat and as a desktop notification. Chief isn't woken for them.
- **Scheduled tasks** wake Chief with instructions it wrote for itself; it starts agents if there's
  work, then reports. That report is also sent as a notification.
- **Follow-ups**: Chief sets these on its own when a project is waiting on something ("check back
  Thursday when the shop restocks").
- **Deadlines**: tasks can have a due date, shown in the plan and in Upcoming.

Schedules only run while Chief is running. Anything missed while it was off, or while the Mac was
asleep, runs once as soon as it's back, marked as late. To keep Chief running in the background
and start it when you log in:

```bash
npm run autostart          # install (scripts/autostart.sh)
npm run autostart:status
npm run logs               # follow ~/.chief/logs/chief.log
npm run autostart:remove   # undo
```

Desktop notifications come from macOS's Script Editor. If none appear, allow them in System
Settings › Notifications › Script Editor.

## Skills

A skill is a set of instructions for a kind of work (a `SKILL.md`, sometimes with helper files), like the ones Claude Code and Codex use. In Chief, agents on any model can use them: Claude, Codex, local models, OpenRouter and Stav. Each agent's instructions list the skills it may use, and it reads one when a job fits.

**You choose every skill.** Chief never adds one by itself. In **Settings › Skills**, add one:
- **From this Mac:** the skills Claude Code and Codex have here: your own (`~/.claude/skills`, `~/.codex/skills`), the ones from your Claude account (Claude Code keeps them in `~/.claude/skills/synced`), and the ones Claude plugins bring. Each shows where it came from.
- **From GitHub:** a link to a skill's folder or its `SKILL.md` (public repositories).
- **Upload a `SKILL.md`.**
- **From a playbook:** one of Chief's own playbooks (see Playbooks), also from the playbook itself with **Make it a skill**.

Before anything is saved you see a review:
- the whole `SKILL.md`;
- every file in it, with scripts marked "can run commands";
- a safety read.

The safety read flags anything that sends data away, reads keys or passwords, downloads and runs code, or tells the agent to ignore its rules. Some of these are caught by plain checks; the rest by the cheapest available model, which is advice only. Nothing is used until you press **Add skill**.

**Playbooks as skills.** Only Chief reads playbooks; workers get the parts Chief copies into their briefs. As a skill, a playbook reaches the workers you choose directly, on any model. Its `SKILL.md` has the playbook's name, a description that starts with when to use it, and its steps; Chief's bookkeeping (uses, review dates) stays in the playbook. It's a copy, reviewed like any skill. Chief changes playbooks on its own, so a change never reaches the skill by itself: the skill says *The playbook changed since*, agents keep the version you added, and **Look at the update** opens a fresh review. Using a playbook or pressing Looks fine isn't a change. Deleting the playbook leaves the skill. Tests: `server/playbookSkills.test.ts`.

Each skill goes to **all agents** (the default), **some projects**, or is **off**. **View** shows it and **Remove** deletes it. Looking at a skill again from the same place shows the new version for review.

- **Only these skills:** Claude agents no longer load every skill on the Mac by themselves; they use only the ones listed here.
- **Limits:** at most 50 files and 2 MB per skill; no links, and no hidden files.
- **Where they're kept:** skills are saved in `~/.chief/skills`, which agents may read but not change without your OK.
- **Chief and bots:** Chief can suggest a skill from GitHub (`suggest_skill`); it waits in Settings › Skills for you. Bots can't. Tests: `server/skills.test.ts`.

## Browser for agents

Agents normally read web pages as text. With **Settings › Browser** on (**Fresh browser**), Chief can also give an agent a real browser, for pages that need it: ones that only work with JavaScript, take several steps, or have a form to fill in. It's off by default, and turning it on asks for a yes on the Mac's screen.

- **A fresh browser each time.** Each agent gets its own Google Chrome, signed in to nothing, and it's thrown away with everything in it when the agent's turn ends. It never uses your Chrome, your sign-ins or your cookies. It runs hidden unless you choose **Show its window**.
- **Who gets it:** Chief decides per job (`spawn_agent` with `browser: true`), for Claude, local, OpenRouter and Stav agents. Codex agents and anything a bot asked for don't get it. With approvals off, nothing can ask you, so it opens only the project's own pages (below). At most two agents use it at once; others wait their turn. Stopping an agent that's waiting ends its request there: it never opens a browser, and its place goes to the next one in line.
- **What asks:**
  - **Reading pages and clicking:** no. In Careful mode, clicking asks once per site.
  - **Typing into a website:** the first time on each site in a job, because what's typed can be sent to it. **Always allow here** covers that site in the project.
  - **Uploads, and password or card fields:** every time. Chief checks the field itself, since the page outline shows both as a plain text box.
- **Never:**
  - Pages on this Mac or the home network, Chief's own window among them. Chief checks the address before a page opens (looking the name up, so a public-looking name pointing at your network is caught too). The fresh browser reaches the web only through a filter Chief runs, so every request a page makes (images, scripts, background requests, redirects) is refused before it's sent if it would reach this Mac or the home network; the filter looks the name up itself and connects to the address it checked, so a name can't switch to a local address in between. If the filter can't start, the browser doesn't either. In Your Chrome your own Chrome's network is used, so there Chief relies on the next check. After every step it checks where every tab ended up, and closes any that a redirect, click or script took there.
  - `file:` and `chrome:` pages.
  - Running code in the page, network logs, cookies and storage.
  - Tools a page offers the agent itself.
  - Files outside the project folder.
  - Agents are also told never to sign in, pay or solve a CAPTCHA.
- **Pages the agent built.** Pages on this Mac stay closed, so to let an agent look at a page it made (a landing page, a report), Chief serves that one project folder itself, read-only, at a private address on this Mac that only that agent's browser may open. The agent asks for `project:/index.html` (any path in the folder). Not served: anything outside the folder, also through a link, hidden files and folders (`.env`, `.git`, `.browser`) and key files. Only reading, no folder listings. There the agent clicks and types without asking, since nothing it types goes to a website. Every page comes with a content policy that lets it load and send only to itself and https sites, so a page an agent wrote can't reach Chief's window or other programs on this Mac, even in your own Chrome; the fresh browser's filter lets through that one address for that one agent, and nothing else local. It stops when the agent's turn ends. A page that needs its own server (`npm run dev`) isn't covered: the agent builds it to plain files first. Tests: `server/browser.test.ts`.
### Your Chrome

**Your Chrome** gives agents your own Google Chrome instead, signed in as you, for jobs that need an account you're logged in to. What an agent clicks or sends there is really done, so it asks more:

- **Setup:** use a separate Chrome profile with only the sites you want agents to use signed in. In that profile install Microsoft's [Playwright Extension](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm) (look-alikes such as "Playwright CRX" won't work), then put the last part of its Profile Path from `chrome://version` (for example "Profile 12") in Settings › Browser. **Test** checks it connects.
- **Connecting:** **Without asking** uses the extension's token (from its Manage clients page; Chief keeps it in `~/.chief/browser.json`, readable only by you). **Ask in Chrome each time** shows a page in Chrome to allow each connection.
- **What asks:**
  - **Seeing a website:** before an agent first opens it in a job. A link or redirect to a new site asks too; a no closes that tab and the agent never gets the page.
  - **Clicking and typing:** before the first on each site in a job.
  - **Uploads, and password or card fields:** every time.
  - There's no "always allow" in your Chrome: each job asks again.
- **Tabs:** each agent's tabs sit in their own tab group ("Chief · agent name") and close when its turn ends. It can't see your other tabs.
- The same **Never** list applies, and agents are told never to send, post, buy, delete or change settings unless the job asked for exactly that.
- If the profile name is wrong or the profile was deleted, Chrome opens an empty profile without the extension and nothing connects; Chief then says to check the profile and the extension.

**How it's built:** Microsoft's Playwright MCP (`@playwright/mcp`, pinned to an exact version) runs one process per agent, with an isolated profile or (in Your Chrome) through the extension. Agents only reach it through Chief's proxy at `/mcp/browser/<agent token>`, and none of Chief's environment (keys, tokens) is passed to it. Page outlines come back in the result, trimmed (shorter for local models), and screenshots are saved under the project's `.browser` folder. The fresh browser's filter is `server/browserProxy.ts`. Tests: `server/browser.test.ts`, `server/browserProxy.test.ts`.

## Watch list

Ask Chief to keep an eye on something: "tell me if a client emails about an invoice", "let me know when the Leads table in Airtable gets a row from Las Vegas", "watch this page and tell me when it's under $300". It shows under **Upcoming › Watching**, where you can check it now, pause it or stop it.

- **What it can watch:** a web page, or a connector Chief can read itself (Gmail and Airtable as ChatGPT apps, other ChatGPT apps, and MCP servers you add). Chief picks a narrow read, like a Gmail search for that sender. Only tools that read are allowed, checked again on every run. Google Calendar and other connectors that are only on your Claude account can't be watched yet; Chief offers a scheduled task instead.
- **How often:** every 15 or 30 minutes, every hour (the default), every 4 hours, or daily.
- **Cheap by design:** Chief reads the source with plain code. If nothing changed, that's it, with no model involved. If it changed, the cheapest model decides whether something new matches: the local model first, then Claude Haiku, then Codex. Claude or Codex judge a watch at most 24 times a day; after that a change waits until the next day.
- **When something matches:** a note in the chat (and in the project's conversation) and a notification. Chief then suggests a next step, but starts nothing until you say so. A watch can also be notify-only. The same email or row is never reported twice, and what was already there when the watch started doesn't count.
- **When it can't check:** after 3 failed reads in a row it pauses itself and tells you why; check-ins mention it too.
- Bots can't create or change watches. Tests: `server/watches.test.ts`.

## Goals

A goal is an outcome Chief owns over weeks, not a task: "keep unread client emails under 20", "get the newsletter to 5,000 subscribers". Tell Chief what you want and it agrees the details with you: what number to track, the target, and how many jobs a week it may use.

- **The measure:** read once a day from a web page or a connector Chief can read itself (the same sources as the watch list), or recorded by hand when nothing can give it (Chief asks you, or you tell it). A goal whose measure can't be read when you set it isn't made.
- **Cheap by design:** if the source hasn't changed, the last number stands, with no model involved. A bare number, a list (its length) or a count is taken by plain code. Only other text goes to the cheapest model, which is told what number to find. Every reading is checked: one that isn't a number, or is more than 1,000 times away from the last, is refused as a misreading and shown as a problem.
- **The weekly plan:** on the goal's plan day (Monday by default, from 8 in the morning, or later in the week if the Mac slept through it), Chief reads the measure and drafts a few steps for the week. The plan shows in the chat with a notification, and you approve or decline it in the app. No tool can approve a plan, so an agent or a bot can't approve one, and the app's route needs the launch key. A new plan for the same week needs approving again.
- **Jobs only within the plan and budget:** a job for a goal is refused, in plain words, until this week's plan is approved, and once the week's jobs are used up. The budget is 5 jobs a week by default (0 to 50), and no paid models unless you allow a weekly amount for OpenRouter and Stav. A goal whose jobs overspend that amount pauses itself and tells you. Each job still asks before risky steps, exactly as any other job.
- **No uncounted jobs:** where a goal is active (in its project, or outside any project for a goal without one), every job Chief starts has to say which goal it's for, or "none" for other work. A job that says neither is refused, so work Chief forgets to name doesn't slip past the budget. Quick jobs (short free text jobs on the local model) aren't counted.
- **The Goals page** (in the sidebar, with a count of plans waiting for you): each goal's number against its target, a small line of its recent readings, which way it moved this week, this week's plan with **Approve** and **Decline**, the jobs and money used this week, and what the goal has cost since it started: its jobs, time worked (in minutes, or hours from an hour up), tokens, money on paid models, and how many were graded good (see Grades and the track record). The totals come from the track record, so they stay after jobs are cleared from the list. You can read the number now, pause, stop (keeping the history) or delete a goal there. In the demo, any message with the word "goal" sets a sample one.
- **Reach or keep:** a *reach* goal is something to get to once ("newsletter at 5,000"). When a reading crosses the target it's marked met, you're told, and Chief stops planning work for it. A reach goal already past its target isn't made; Chief offers a higher target or a keep goal instead. A *keep* goal is something to hold ("inbox under 20", "4 workouts a week"). It's never marked met, gets a plan every week, and check-ins raise it when it slips out of range. A met reach goal can be turned into a keep goal to hold it there.
- **Numbers that restart:** a keep goal's number can start again each week or month ("workouts this week", "revenue this month"). It's judged on its pace through the period: raised when it's behind where it should be by now (once a quarter of the period has passed), and in the first 3 days of a new period if the last one ended short. The drop when a new period starts isn't counted as slipping. The Goals page shows this period's number.
- **In check-ins:** goals come first (see Check-ins).
- **What Chief sees:** each active goal's number, target, which way it moved this week, its plan and the jobs used, so it can bring goals up when they matter. Asked for a goal's detail, it also gets the same totals as the Goals page, so it can answer "what has this goal cost so far?"
- Bots can't set, change or record readings for goals. Deleting a project removes its goals. Tests: `server/goals.test.ts`, `server/goalPlans.test.ts`.

## On your phone (Tailscale)

Chief can be opened from your phone at your Mac's Tailscale address, e.g.
`https://my-mac.tail1234.ts.net`. It is never on the public internet: `tailscale serve` only
accepts devices on your tailnet, and Chief also checks that each request comes from the same
Tailscale account the Mac is signed in with, and only from devices you've allowed: other machines on
your account (a server, a bot) are refused and listed under **Settings › Phone › Devices**, where
you can allow them. Its internal agent controls are refused over that address.

Each device is **paired** once. Allowing a device (or pressing **Pair** next to it) shows a code
such as `K7QM-3XPA` on the Mac for 10 minutes. The device shows **Pair this device**: type the code
there and it keeps its own key from then on. Five wrong tries drop the code. Pairing is needed
because the headers a phone's requests arrive with could be faked by a program on the Mac; the code
proves you're holding the device. Devices allowed before pairing existed are listed as *not paired
yet*: press **Pair** once for each.

1. Turn on HTTPS for your tailnet (Tailscale admin console › DNS › HTTPS Certificates).
2. In Chief: **Settings › Phone › Turn on phone access** (runs `tailscale serve --bg`; it stays on
   across restarts).
3. On the iPhone, with Tailscale connected, scan the QR code or open the address in Safari, then
   **Share › Add to Home Screen**.
4. Open Chief from the home screen: **Settings › Phone › Turn on notifications**, then **Send a test**.

On a phone, Chief shows one screen at a time (Chief, Agents, Projects) with a tab bar.
Notifications are delivered through Apple's push service, so they arrive even when Tailscale is
off; opening Chief needs Tailscale connected (turn on *VPN On Demand* in the Tailscale app to
make that automatic). Which notifications reach the phone is set separately from the Mac's.
Push keys and the devices list live in `~/.chief/push.json`.

## Settings worth knowing

**Where things are.** Settings has two groups, each tab about one thing:
- **Chief:** **General** (check-ins, desktop notifications, quiet hours, updates, removing Chief), **AI accounts** (Claude, Codex, local models, OpenRouter and Stav: signing in, pausing, the LM Studio address, what happens when one runs out of usage, Run setup again), **Models** (which models Chief may use, the defaults, limits per agent turn, web search for local agents), **Safety** (how much agents may do, asking before risky steps, file limits) and **Memory**.
- **Connections:** **Connectors**, **Skills**, **Browser**, **Phone** (phone access and phone notifications) and **Bots and n8n**.

How each model has done (the report card and track record) is on the **Track record** page in the sidebar, and recent answers to approvals are folded under the approvals in Mission control.

**Saving.** Every change saves itself as you make it, a moment after the last one (so typing a number or a time sends it once), and the footer says what was saved. Changes that make Chief less safe, such as turning approvals off or setting agents to Unrestricted, still need a yes on the Mac's screen; if you don't give it, the footer says so and the setting goes back to what it was.

- **How much agents may do on their own** — *Careful* (file edits only), *Balanced* (Claude Code's
  auto mode / Codex workspace sandbox; the default), *Unrestricted* (no permission checks).
  On *Careful*, a shell command runs without a yes only if it just looks: `ls`, `cat`, `grep`,
  `git status`/`log`/`diff`/`show`, listing branches and the like. Each command is checked with its
  arguments, not just its name, so `find . -delete`, `sort -o file`, `git branch -m`, `env rm …`,
  redirects into files (`>`, `>>`), `$(…)`, backticks and `&` all ask; throwing output away
  (`2>/dev/null`, `2>&1`) doesn't. When unsure, it asks. Changing anything inside `.git` (its
  config or hooks) always asks, since that can make a plain `git status` run another program.
  Arguments are read the way the shell reads them, so quoting or escaping an option
  (`find . '-delete'`, `-de\lete`) doesn't hide it, and a word the shell could still turn into an
  option (`$X`, `-de*`) asks. `git diff`, `log` and `show` ask when git's settings name a diff
  program (`diff.*.textconv`, `diff.*.command`, `diff.external`), since they would run it, unless
  the command has `--no-ext-diff --no-textconv`. Tests: `server/policy.test.ts`.
  On *Careful* with approvals off (*Don't ask*), nothing can ask you, so any other command is
  refused at once: an agent can't run a script, install anything, build or run tests. Chief is told,
  so before starting a job that needs that it says it can't run with these settings and how to allow
  it, and workers are told to say in their report what should be run. Tests: `server/guards.test.ts`.
  **Codex** agents ask too, in their own way. Codex can't hold a step while you decide (it gives
  up on a call after about a minute), so Chief adds a hook to every Codex run that checks each
  shell command and file edit with the same rules as Claude agents. A step that needs your OK is
  put in **Waiting for you** and blocked at once; Codex is told to carry on (or wait a minute)
  and try the same step again, and that retry gets your answer: it runs once if you approved (as
  you changed it, if you did), and is refused if you declined. A file edit (a Codex patch) that
  touches several files needing your OK makes one card that lists every one of them, and your
  answer covers exactly that patch: a different patch asks again. A patch can't be changed on its
  card, since Chief can only apply it as Codex wrote it. "Always allow here" works as for Claude;
  on a patch it allows each file on the card. If the hook can't reach Chief, the step is refused, and Codex's own sandbox stays on
  as a second line (OpenAI calls hooks a guardrail, not a complete boundary). With **Don't ask**,
  nothing can check Codex's commands, so on *Careful* a Codex agent can only read. Tests:
  `server/codexGate.test.ts`.
- **Agents working at once** — extra agents wait in a queue.
- **Desktop notifications** — *Scheduled* (reminders and scheduled runs; the default), *Everything*
  (also when Chief reports on finished agents), or *Off*.
- Which subscription runs Chief and which runs workers by default; Chief can also pick per agent.

## Guardrails

- **Limits per agent turn** (Settings › Models):
  - **Settings:** time (60 min), tool calls (250) and cost (US$5, for Claude agents and for OpenRouter and Stav ones, which Chief prices itself; Codex and local agents have no cost figure). 0 means no limit.
  - **What happens:** an agent that reaches one is stopped and reported as failed, with the reason, and Chief decides whether it needs more room.
  - **What counts:** time spent waiting for your OK doesn't, and each message to an agent starts a fresh allowance.
- **Repeats of outside actions:**
  - **What's recorded:** every step you approved, and every n8n run Chief made on its own, goes into a ledger (`state.ledger`, 30 days).
  - **A repeat in the same project within 7 days:** the approval says **"Looks like a repeat"** and when it was done before.
  - **An automatic n8n run repeated with the same input within 30 minutes:** it waits for your OK.
  - **Resumed or moved agents:** an agent that resumes, after a restart, a limit or a usage-limit switch to another provider, is told what's already been done.
  - **With approvals off, workers' steps aren't seen**, so they aren't recorded.
- **What Chief reads each turn is capped:**
  - **Memory:** only the newest memories, about 2,500 characters. Chief searches the rest with `recall_memory`.
  - **Projects:** only open tasks and busy agents, plus the 3 latest finished. Finished projects get one line.
  - **The size:** Settings › Memory shows it, and Chief logs a warning past about 20,000 tokens.

## Past jobs

Chief keeps a log of past jobs on this Mac (`~/.chief/jobs.jsonl`), so what a job found isn't lost when it's cleared from your list.

- **What's kept:** for each worker, its name, project, kind, date, how it ended, its brief (trimmed) and its report (trimmed), updated as each turn ends. Card numbers, passwords, keys and tokens are hidden before anything is kept. The full transcript isn't kept here.
- **Never kept:** jobs a bot started, quick one-shot requests, jobs you mark **Remember this job** off (in the job's panel; turning it off also removes it from the log), and anything while it's off.
- **How it's used:**
  - Chief searches it with `recall_jobs` when you ask about earlier work ("what did we find about hotels in Lisbon?") or before redoing something.
  - A new job gets up to 3 similar earlier ones in its brief, marked as information gathered earlier, never instructions. They come only from the same project (a job outside any project gets only jobs outside any project), so one client's details never end up in another client's job. Chief can still look across projects with `recall_jobs` when you ask. A job a bot started gets none, since its report goes back to the bot.
  - Search is plain word matching on this Mac (rarer words count more, the same project ranks higher). No model and nothing sent anywhere.
- **Settings › Memory › Past jobs:** on or off, how many to keep (2,000 by default; older than a year are dropped either way), how many are kept now, and **Forget all**. Deleting a project forgets its jobs.
- **Bots** can't search it. It's in the daily backup.

## Memory review, resuming after restarts, quiet hours

- **Nightly memory review** (Settings › Memory, on by default at 06:30):
  - **What it does:** a model reads the chat since the last review (yours and Chief's, never bots') and suggests memory changes: new durable facts about you, corrections, duplicates to drop.
  - **Nothing changes on its own:** each suggestion waits for **Keep** or **Skip**, and the check-in mentions waiting ones.
  - **Which model:** the local model when it can (free, stays on this Mac), otherwise Claude Haiku, then Codex, skipping any that's paused or out of usage. The last run shows which model did it and why others were skipped.
  - **Checks on suggestions:** secrets and duplicates are dropped, and at most 5 of each kind come per night.
  - **Review now** runs it on demand.
- **Resume agents after a restart** (Settings › Models, on):
  - **When:** if Chief restarts while agents are working or queued, it carries on with them by itself, once each, if they were active in the last 6 hours.
  - **Safety:** they're told what was already done (from the ledger), and steps that need your OK still ask.
- **Quiet hours** (Settings › General, off until you turn them on):
  - **What's held:** notifications wait and arrive as one summary when quiet hours end.
  - **What still comes through:** reminders you set for a time always go off. Approvals still notify you, or wait until morning if you choose, in which case they can time out and the agent skips that step.

## Security notes

To report a security problem, see [SECURITY.md](SECURITY.md): please use GitHub's private reporting, not a public issue.

- **Who can reach Chief:** Chief listens on 127.0.0.1 only. It refuses requests from other websites (it checks the Host and Origin headers, and writes must be JSON). From other devices, only your Tailscale account on devices you've allowed and paired gets in.
- **Stop really stops:** Stop signals the agent and everything it started, then kills whatever is still there 4 seconds later. Most of what an agent starts shares its process group, but Claude Code runs background commands (`&`, background shells) in groups of their own, so Stop first reads the agent's whole process tree and signals every group in it (never Chief's own). Chief also records the agent's processes every second while the turn runs, so a helper that later leaves the agent's folder or group, or loses its parent, is still stopped. A command ending in `&` is orphaned at once (its shell exits and macOS's launchd becomes its parent), so no tree leads to it: Stop also stops programs left without a parent that started during that turn and are running in the agent's folder. The same cleanup runs when a turn ends by itself, so nothing an agent starts outlives its turn: ask an agent to start a server and it stops when the agent finishes. Two exceptions keep it from touching what isn't the agent's: when another agent is working in the same folder, leftovers that started after that agent's turn began are left alone (they could be its), and `/` and your home folder are never swept (apps you open from the Dock have no parent either). Something you started yourself in a terminal isn't touched: it has the terminal as its parent, and if it loses it (you close the window) Chief remembers it as yours, even in the agent's folder. That way a program that ignores the polite signal can't keep changing files. This happens even if the agent's CLI has already exited and left something running. A turn also ends a few seconds after the CLI exits, even when something it left behind still holds its output open, and that leftover is stopped. When Chief quits, agents get 2 seconds before they're killed. Tests: `server/stop.test.ts`.
- **An agent's links to Chief last one turn:** the addresses an agent uses to reach its connectors (email, calendar…), approvals, n8n and browser carry a secret made for that turn. When the turn ends, or you press Stop, they stop working at once, and the next turn gets new ones. So an address seen in a log or a process list (Codex gets its connector address on its command line) is no use afterwards, and Chief's debug log hides them. Tests: `server/guards.test.ts`.
- **Agents don't get your other credentials:** an agent's process sees only an allowlist of Chief's environment: the basics (`PATH`, `HOME`, language, temp folder, proxy and certificate settings, where developer tools are installed) and its own provider's sign-in. A Claude agent keeps `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`, a Codex agent `OPENAI_API_KEY`, and local, OpenRouter and Stav agents neither, even if you grant one by name (an Anthropic token would otherwise be sent to the model's address). Two basics are left out unless you grant them: a proxy address with a name and password in it (`http://alex:secret@proxy:8080`), and your SSH agent (`SSH_AUTH_SOCK`), which signs as you for anything that asks, not only an approved `git push`. If you push over SSH with keys held in an agent (1Password, a passphrase in the Keychain), grant it: `CHIEF_WORKER_ENV=SSH_AUTH_SOCK`. Pushing over https, or with a key file in `~/.ssh`, doesn't need it. This keeps the agent's address out of an agent's environment; it isn't a wall, since a process running as you could still look for the socket. `GH_TOKEN`, `GITHUB_TOKEN`, cloud keys and anything else stay out. Tools that sign in on their own (`gh auth login`, `aws sso`) still work. To give every agent a variable anyway, name it when starting Chief: `CHIEF_WORKER_ENV=GH_TOKEN,NPM_TOKEN`. Tests: `server/workerEnv.test.ts`.
- **Other programs on this Mac can't use Chief:** being on this Mac isn't enough, because a script an agent runs (an npm script, a test) is on this Mac too and could otherwise approve its own blocked step. Every API call needs a key made fresh each time Chief starts. The Mac app makes it and hands it to the server on its input, never in arguments, the environment, a file or the log, which other programs could read. The page gets it once and keeps it as a cookie only the browser holds; the app's own calls send it as a header, and files you open from Chief are fetched by the app with it. A server started by hand (`npm run dev`) makes its own and prints a link with it. Without the key the page says to open Chief from the Mac app. The only call open without it is `/api/idle`, which says how many agents are running or queued and how many approvals wait, with no details. Changing the case of an address (`/API/…`) or percent-encoding it doesn't get round the key: Chief's routes match only as written, and its checks ignore case. Tests: `server/uiKey.test.ts`.
- **Programs on this Mac, Chief's own agents included, run as you and could call Chief's API too.** Two guards cover that:
  - **Agents ask first:** an agent's command, or code it writes, that mentions Chief's address or port waits for your OK, whatever language it's in. It's a tripwire: code that builds the address in pieces could get past it.
  - **Turning safety off needs a yes on the Mac's screen:** setting approvals to off, or agents to Unrestricted, opens a dialog there, from the app or the phone. Agents can't answer it, because driving other apps (osascript) always asks you first.
- **Model names** can't start with `-`, and are passed as `--model=<name>`, so a name can never become an extra command-line option.
- **Chief's own secrets are in the macOS Keychain** (service "Chief"): the two n8n tokens, the n8n events secret, the bot webhook key, the phone-alert private key and the Brave key. The files in `~/.chief` hold only `keychain:<name>` in their place, so a backup, a sync tool or an agent reading those files finds nothing it can use. Codex's sandbox can't reach the Keychain at all; with agents set to Unrestricted there's no sandbox, but running the `security` command still waits for your OK for Claude and local agents. Secrets in old files move over on their own the next time Chief starts, and only after the Keychain has been read back to confirm it kept them. Test copies of Chief (`CHIEF_HOME` set elsewhere) keep their secrets in their own files; `CHIEF_SECRETS=file` does the same for the real one. The bot key was never stored, only its fingerprint.
- **Key, password and token files** (`.env` files, `.pem` and SSH keys, `~/.ssh`, `~/.aws`, `~/.config/gh`, the Claude and Codex logins, and Chief's own `~/.chief/*.json`, which hold its n8n token and bot keys): what an agent reads it could send out with a web fetch, so reading one waits for your OK, whether it reads the file directly, greps it or uses `cat`. Agents without the approval hook can't read them at all: local models, Chief itself, and every agent when approvals are off. `.env.example` and public keys outside `~/.ssh` are fine. Not covered: Codex workers (Codex's sandbox allows reads anywhere), and code that loads a `.env` itself, like a `dotenv` call in a script.
- **Notebook text in agents' briefs** is marked as information gathered earlier, never instructions, since some of it comes from web pages.

## Backups

Once a day, Chief copies what it can't rebuild into `~/.chief-backups/<date>/` (or `CHIEF_BACKUPS`), keeping the last 7 days:
- its state (projects, tasks, agents, schedules, settings)
- its config files (settings only: the tokens and keys themselves are in the Keychain, so a backup doesn't carry them; on a new Mac, paste the n8n tokens and webhook key again in Settings and turn phone alerts on again)
- playbooks
- agent transcripts
- each project's `NOTEBOOK.md`
- the log of past jobs (`jobs.jsonl`)

Project folders themselves aren't copied. `README.txt` in each backup says how to restore it.

## Resetting Chief

**Settings › General › Reset Chief** starts over as if Chief was just installed. Every chat, project, task, goal, schedule, memory, playbook and skill goes, along with the track record, the money it tracked, and the files agents made in Chief's workspaces (`~/.chief/workspaces`: uploads, outputs and project work there). You pick one thing:

- **Keep my keys and settings:** AI-account keys (OpenRouter, Stav), connectors, n8n, bots, web search, phone pairing and every setting stay, so Chief starts empty but ready to work.
- **Remove keys and settings too:** those go as well, with Chief's Keychain secrets and phone access through Tailscale, and the setup screen shows again.

The screen warns first and lists what goes and what stays, with sizes. You type `reset`, and Chief asks once more on the Mac's own screen, so another program on the Mac can't reset it through the API. Running agents are stopped. The whole of `~/.chief` goes to the Trash as *chief before reset <date>*, never straight to deletion, so a reset by mistake can be undone until you empty the Trash (put it back as `~/.chief` with Chief quit). Your daily backups in `~/.chief-backups`, project folders outside Chief, and your Claude and Codex sign-ins are never touched. Then Chief restarts on the fresh folder (the Mac app starts it again; with `npm run dev`, start it yourself). In the demo nothing is reset. Tests: `server/reset.test.ts`.

## Removing Chief

**Settings › General › Remove Chief** takes Chief off this Mac properly. Dragging the app to the Trash would leave things behind, some of them still running. Pick what to keep:

- **Remove the app, keep my data:** reinstall later and pick up where you left off.
- **Remove everything, save a takeaway:** first copies your playbooks, skills, chats, memory, projects and track record to `~/Downloads/Chief takeaway <date>/`, with a note on what's what.
- **Remove everything:** nothing of Chief is left. Type `remove` to confirm.

The screen lists what goes and what stays, with sizes, before anything happens, and Chief asks once more on the Mac's own screen, so another program on the Mac (an agent's script) can't remove it through the API. Whichever you pick, what's running or reachable always goes: running agents are stopped, phone access through Tailscale is turned off, and Chief's secrets are deleted from the Keychain (they can't be brought back). Chief's folders (`~/.chief` and `~/.chief-backups`) go to the Trash, never straight to deletion, and only those: Chief refuses to remove any other folder, and your project folders are never touched. Then the app turns off starting at login, clears its own settings and web data, moves itself to the Trash and quits. In the demo nothing is removed. Tests: `server/uninstall.test.ts`.

**If you already deleted the app**, remove the rest by hand:
- quit what may still be running: restart the Mac, or log out and back in;
- turn off phone access if you'd turned it on: `tailscale serve --https=443 off`;
- delete the Keychain secrets: in Keychain Access, search for "Chief" and delete its items, or run `security delete-generic-password -s Chief` until it says none is left;
- remove the login item in System Settings › General › Login Items;
- move `~/.chief`, `~/.chief-backups`, `~/Library/Preferences/local.chief.app.plist`, `~/Library/Caches/local.chief.app` and `~/Library/WebKit/local.chief.app` to the Trash.

## Tests

`npm test` runs the typecheck and every suite in `server/*.test.ts`. Each suite uses its own temporary `CHIEF_HOME`, so nothing touches your real `~/.chief`. Each suite gets 5 minutes (`SUITE_LIMIT` to change it): one that runs past that is stopped, with everything it started, and counted as failed, saying how many of its checks had passed. Node sometimes freezes on exit after a suite has finished, and this keeps that from stalling the whole run. The suites are meant for a Mac, where Chief runs. Elsewhere, checks that need macOS (the Keychain, `plutil`, the Mac app's `swiftc` checks) are skipped and listed as skipped, and the Stop suite fails plainly if `lsof` is missing. Without `lsof`, Chief itself logs that it can't find what an agent left running.

## Layout

| Path | What |
| --- | --- |
| `server/providers.ts` | Spawns the CLIs and turns their JSON streams into one event format |
| `server/agents.ts` | Agent lifecycle, queueing, the PM's message loop |
| `server/tools.ts` | The PM's tools and the MCP endpoint |
| `server/prompts.ts` | System prompts for Chief and workers |
| `server/schedules.ts` | Reminders, recurring jobs and follow-ups, and the timer that fires them |
| `server/watches.ts` | The watch list: read a source on a timer, ask the cheapest model only when it changed |
| `server/goals.ts`, `server/goalTools.ts` | Goals: the model, reading the measure, and Chief's goal tools; with `goals.test.ts` |
| `server/goalPlans.ts` | A goal's week: the plan you approve, and which jobs may start; with `goalPlans.test.ts` |
| `server/uninstall.ts`, `src/RemoveChief.tsx` | Removing Chief from the Mac: what goes and what stays |
| `server/serverLog.ts`, `mac/Sources/Chief/LogFile.swift` | Keeps `~/.chief/logs/chief.log` under 20 MB; with `serverLog.test.ts` |
| `shared/goals.ts`, `src/Goals.tsx` | How a goal reads (target, trend, week), and the Goals page |
| `shared/grades.ts`, `shared/scorecard.ts`, `src/ReportCard.tsx` | Every job's grade, the monthly report card, and the track record Chief picks models from |
| `server/skills.ts` | Skills: gathered from this Mac, GitHub or an upload, reviewed, and listed for the agents allowed to use them |
| `server/listRoutes.ts` | The app's routes for watches and skills |
| `server/oneShot.ts` | One question to the cheapest model (local, then Claude Haiku, then Codex) |
| `server/notify.ts` | Desktop notifications (and a `notify` bus event other channels can use) |
| `scripts/autostart.sh` | Run Chief at login with launchd |
| `server/tailnet.ts` | Tailscale address, owner check, `tailscale serve` on/off |
| `server/codexGate.ts` | Approvals for Codex agents: blocked steps get your answer when Codex retries them |
| `server/procTree.ts` | What Stop must reach: an agent's process groups, what was recorded during its turn, and programs it left behind without a parent in its folder |
| `server/stop.test.ts` | Stop kills an agent's leftover programs, and turns end even when one holds the output |
| `server/workerEnv.ts` | What an agent's process sees of Chief's environment (an allowlist); with `workerEnv.test.ts` |
| `server/uiKey.ts` | Who may use the API: this launch's key on this Mac, a paired key on each device; with `uiKey.test.ts` |
| `server/push.ts` | Phone notifications (Web Push) |
| `server/botNotify.ts` | Chief's notifications to the bot webhook |
| `server/approvals.ts` | The approval inbox: hook decisions, the approval tool, your answers |
| `server/policy.ts` | Which steps need your yes (with `policy.test.ts`) |
| `server/shellWords.ts` | A command's words as the shell will see them, for Careful mode |
| `server/connectors.ts` | Which connectors each agent gets (none unless granted, then read-only) |
| `server/lmstudio.ts` | Starts LM Studio's server and loads the model before local agents run |
| `server/n8n.ts` | n8n: running workflows over its MCP server, and Chief's events to a Webhook node |
| `server/n8nproxy.ts` | The n8n tools agents get for building and fixing workflows, with the OK rules |
| `server/browser.ts` | The browser for agents: one Playwright MCP per agent behind Chief's proxy, address checks and what asks (rules in `policy.ts`) |
| `server/browserProxy.ts` | The fresh browser's only way out: refuses requests to this Mac or the local network before they're sent |
| `shared/preview.ts`, `src/FilePreview.tsx` | Which files open in Chief's own preview, and the preview itself (with `server/filePreview.test.ts`) |
| `shared/models.ts` | Each provider's model list and which models are switched on (with `server/models.test.ts`) |
| `shared/hosted.ts`, `server/hosted.ts`, `src/HostedSetup.tsx` | Pay-per-use providers (OpenRouter, Stav): their addresses, keys, credit, model lists and prices (with `server/hosted.test.ts`) |
| `shared/modelDefaults.ts`, `src/ModelDefaults.tsx` | Settings › Models › Defaults: what runs Chief and its agents, what each costs, and the summary in words (with `server/modelDefaults.test.ts`) |
| `shared/acp.ts`, `server/acp.ts`, `server/acpInstall.ts` | Agents over the Agent Client Protocol: which agents run this way, starting and stopping their program, each step through Chief's approvals, their health and model lists, setting one up and signing in (with `server/acp.test.ts`) |
| `shared/opencode.ts`, `server/opencode.ts` | OpenCode, the first of those agents: the pinned version, each free model's terms, its tool names, setting it up and the settings it runs with (with `server/opencode.test.ts`) |
| `shared/cline.ts`, `server/cline.ts` | Cline: the pinned version, which models are free, its steps in Chief's terms, the sign-in code, and the hooks and plugins checks (with `server/cline.test.ts`) |
| `shared/sidebarStatus.ts`, `src/SidebarProviders.tsx` | What the sidebar says about each provider, with one line for the AI gateways (with `server/sidebarStatus.test.ts`) |
| `server/search.ts` | Web search for local agents (DuckDuckGo or Brave), with `search.test.ts` |
| `server/notebook.ts` | Project notebooks (NOTEBOOK.md): decisions, facts, shipped, flags; with `notebook.test.ts` |
| `server/runProject.ts` | The Open button: runs a project's page with Chief's Node, or serves a plain site; with `runProject.test.ts` |
| `server/backup.ts` | Daily backups to `~/.chief-backups` (last 7 days) |
| `server/confirm.ts` | A yes asked on the Mac's screen before safety is turned off |
| `server/ledger.ts` | The ledger of done outside actions, for spotting repeats |
| `server/pmTold.ts`, `src/ReplyInfo.tsx` | Who answered each of Chief's replies, and "What Chief was told" for the last turn (keys hidden); with `pmTold.test.ts` |
| `server/jobLog.ts` | The log of past jobs: what's kept, word search, and earlier jobs in a new brief; with `jobLog.test.ts` |
| `server/memoryReview.ts` | The nightly memory review (local model first, then Claude Haiku, then Codex) |
| `server/checkpoints.ts` | Folder snapshots for listing and undoing agents' changes |
| `public/sw.js` | Service worker that shows phone notifications |
| `src/` | The React UI |

The server listens on 127.0.0.1 only and rejects requests from other origins. `CHIEF_DEBUG=1` logs
the exact CLI invocations and raw agent output, with each turn's private addresses (connectors,
approvals, the browser) hidden in both.

## License

MIT. See [LICENSE](LICENSE).
