# Contributing to Chief

Thanks for helping. Chief is a personal agent harness that runs on your own Mac and your own
subscriptions, so the bar is simple: it has to stay safe to leave running, and easy to understand.

## Where to start

- **See it first.** `npm install && npm run demo` runs Chief with simulated agents: no subscription,
  no usage, no setup. Open the link it prints. Most interface work can be done this way.
- **Pick an issue.** Issues labelled
  [good first issue](https://github.com/carloscardona/chief/issues?q=is%3Aopen+label%3A%22good+first+issue%22)
  are small and self-contained; [help wanted](https://github.com/carloscardona/chief/issues?q=is%3Aopen+label%3A%22help+wanted%22)
  ones are bigger. Say in the issue that you're on it, so two people don't do the same work.
- **Not sure?** Ask in [Discussions](https://github.com/carloscardona/chief/discussions) before
  writing a big change. A short note about the approach saves a rewrite.

## Getting set up

```bash
npm install
npm run demo        # simulated agents, no subscription usage, data in .chief-demo/ — http://localhost:4487
npm run dev         # the real thing, data in ~/.chief — http://localhost:4477
npm test            # typecheck + every suite in server/*.test.ts
```

You need macOS for the full feature set (the Mac app, the Keychain, desktop dialogs), Node.js, and
the Claude Code CLI. Codex, LM Studio, Tailscale and n8n are optional. `npm run demo` needs none
of them.

**Building the app.** `npm run mac` builds a developer copy of the Mac app that runs from this
folder. It's signed with your Developer ID if the keychain has one (so macOS remembers what you
allowed it across rebuilds), or for this Mac only if not, or with `CHIEF_UNSIGNED=1`. The first developer build may show a keychain dialog saying codesign wants to access a key; automated builds can set `CHIEF_UNSIGNED=1` to skip it. `npm run release` builds the downloadable one, `mac/build/Chief-<version>.dmg` (Apple
silicon). It carries its own Node (the version and checksum are pinned in `scripts/build-mac.sh`)
and the server packed into one file. It's signed with the maintainer's Developer ID and notarized
by Apple, which needs their certificate and a saved `notarytool` profile (the top of
`scripts/build-mac.sh` says how). Without them, `CHIEF_UNSIGNED=1 npm run release` builds an
unsigned copy for your own testing. Test a release build with its own data:
`CHIEF_PORT=4516 CHIEF_HOME=/tmp/chief-rel /path/to/Chief.app/Contents/MacOS/Chief`.

**Never test against your real data.** Each test suite makes its own temporary `CHIEF_HOME`. For
a manual check, run a copy with `CHIEF_HOME=/tmp/chief-test PORT=4516 npm run dev`. A copy like
that keeps its secrets in its own files, never in your Keychain.

**Using a coding agent?** `AGENTS.md` (read by Codex; `CLAUDE.md` points Claude Code to it) has the
short version of these rules, plus how to restart a running Chief and publish a release.

## Making a change

- **One change per pull request,** with a test. New behaviour gets a check in an existing
  `server/*.test.ts` suite, or a new suite (`scripts/test.sh` picks up any `*.test.ts`).
- **Safety rules live in code, not prompts.** What needs the user's OK is decided in
  `server/policy.ts`, with tests in `server/policy.test.ts`. If you change what agents may do,
  change and test it there. Don't rely on asking the model nicely.
- **Interface text is plain language.** Say what happens ("Sends an email from your Gmail"), not
  how it's built. Keep it short, and avoid jargon in anything the user reads.
- **No secrets in the repo,** not even in tests. Use obviously fake values (`alex@example.com`,
  `tok`), and keep personal details out of examples.
- **Update the README** when you add or change a feature someone would use.
- **Formatting is automatic.** Run `npm run format` before you commit. `npm test` checks it, using the settings in `.prettierrc.json`.
- Run `npm test` before you push. Pull requests should pass it.

## Reporting problems

Open an issue with what you did, what you expected and what happened. Include the relevant lines
from Chief's log (`npm run logs`, or the terminal it runs in). Remove anything personal first:
log lines can contain project names, prompts or email subjects.

**Security issues:** please don't open a public issue. Use GitHub's "Report a vulnerability"
(private security advisories) on this repository instead.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
