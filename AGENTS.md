# Notes for coding agents

Chief is a local agent harness: an Express server (`server/`), a React UI (`src/`), types and logic
shared by both (`shared/`), and a Swift Mac app that wraps them (`mac/`). People run it on their own
Mac with their own subscriptions, so it has to stay safe to leave running. Read `CONTRIBUTING.md`
for the full rules and the README's "Layout" section for where things live. This file is the short
version, plus what tends to go wrong.

## Commands

- `npm run demo`: simulated agents, data in `.chief-demo/`, http://localhost:4487. Use this to look
  at UI changes. It hides some real-only sections (Models, bots, n8n).
- `npm test` (`scripts/test.sh`): typecheck, format check, then every `server/*.test.ts`. Use it
  rather than running suites with `npx tsx` directly, which leaves `chief-*-test-*` folders in the
  temp directory.
- `npm run format` before committing. `npm test` fails on unformatted code.
- `npm run mac` builds the developer Mac app; `npm run release` builds the downloadable dmg.

## Rules

- **Never touch real data.** `~/.chief` and `~/.chief-backups` belong to the person running Chief.
  Tests make their own temporary `CHIEF_HOME`; manual checks use the demo or
  `CHIEF_HOME=/tmp/chief-test PORT=4516 npm run dev`.
- **Safety lives in code, not prompts.** What needs the user's OK is decided in `server/policy.ts`
  and tested in `server/policy.test.ts`. Weaker models (local ones, some OpenRouter models) make
  predictable mistakes such as filing work under the wrong project or returning malformed JSON:
  guard against those in code too.
- **Every behaviour change ships with a test and a README update in the same commit.**
- **Plain language in the interface.** Say what happens, not how it's built.
- **No secrets or personal details** in code, tests or examples. Use `alex@example.com`, `tok`.
- **Keep big files from growing.** `src/Settings.tsx` (over 1,000 lines) and `server/agents.ts`
  should not get bigger: put new settings in their own component (like `src/UpdateSettings.tsx`)
  and new server features in their own module.
- **Don't `git stash` or switch branches while tests or a build run in the background**; they read
  the working tree. Compare with old code in a separate worktree.

## Restarting a running Chief

The developer Mac app (`~/Applications/Chief.app`) runs the server from this folder on port 4477.

- First check it's idle: `curl -s localhost:4477/api/idle` shows `running`, `queued` and
  `approvals` all 0. (The rest of the API needs the app's key, so `/api/state` answers 401.)
- Manual checks of the UI: `npm run demo` and `npm run dev` print a link with a key; open that,
  not the bare address.
- Server-only change: `kill -TERM` the process listening on 4477; the app starts it again.
- Swift change: quit the app (`kill -TERM $(pgrep -x Chief)`; wait with `pgrep -x Chief`, not
  `pgrep -f`, which matches the waiting command itself), then `npm run mac` and
  `open ~/Applications/Chief.app`.

## Releasing (maintainers)

1. `npm test`, then `npm version X.Y.Z --no-git-tag-version`.
2. `npm run release`, which builds `mac/build/Chief-X.Y.Z.dmg`, signed with the Developer ID in the
   login keychain and notarized by Apple (profile `chief-notary`; a few minutes). It stops if it
   can't sign or Apple doesn't accept it: don't publish an unsigned build. Attach it twice: as `Chief-X.Y.Z.dmg`
   (so the download shows its version) and as `Chief.dmg` (the README's "latest" link needs that
   name). Put the SHA-256 in the notes, and start them with "Chief X.Y.Z".
3. Commit "Version X.Y.Z", tag `vX.Y.Z`, push `main` and the tag.
4. `gh release create vX.Y.Z Chief-X.Y.Z.dmg Chief.dmg --title "Chief X.Y.Z" --latest`, then
   download both back and compare the SHA-256.
5. `scripts/bump-cask.sh` points the Homebrew cask (`carloscardona/homebrew-tap`) at the new
   release: it downloads the dmg, checks it's notarized and pushes the new version and SHA-256.

The app's update notice reads the latest GitHub release, so only publish finished, tested builds.
