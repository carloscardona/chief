# Security

Chief runs AI agents on your own Mac, with your files, your connectors and your subscriptions. A
security problem in it can mean an agent doing something you didn't approve, so reports are very
welcome.

## Reporting a problem

Please don't open a public issue. Use GitHub's private reporting instead: on this repository, open
the **Security** tab and choose **Report a vulnerability**. Only the maintainer sees the report.

Helpful to include:

- the Chief version (Settings, or `package.json`) and your macOS version;
- what an attacker needs first (a web page you visit, a message to a bot, a file an agent reads, a
  program already running on your Mac);
- the steps to reproduce it, and what happens that shouldn't.

Chief is maintained by one person in their spare time. You'll get an answer as soon as possible,
usually within a week. A confirmed problem is fixed in a new release, and the release notes credit
you unless you'd rather not be named.

## Supported versions

Only the latest release gets fixes. The app shows when a newer one is out (Settings › Phone & alerts
› Updates).

## What counts

The README's **Security notes** and **Approvals** sections describe what Chief promises. A way
around any of them is in scope. For example:

- a step that should wait for your OK going ahead without it, or an agent or a bot approving its own
  step, a goal's plan or a skill;
- another website, or another program on your Mac, using Chief's API without the key the app makes
  at launch;
- an agent getting a credential it shouldn't (another provider's key, `GH_TOKEN`, a secret in the
  Keychain) or reading a protected file without asking;
- anything reachable from outside your Mac other than through your own Tailscale devices;
- an agent's process outliving Stop, or a link meant for one turn working after it.

## What doesn't

- **The app isn't signed by Apple yet**, so macOS warns about it the first time it opens. That's
  expected until signing is in place, and the README says how to open it.
- **Agents run as you.** With approvals off, or agents set to Unrestricted, they can do what you can.
  That's the setting working as described, not a bug.
- **Prompt injection that gets a model to *ask* for something.** Chief assumes models can be talked
  into anything; what matters is whether the step still waits for your OK. Report it if it doesn't.
- Problems in Claude Code, Codex, LM Studio, n8n or other tools Chief starts: please report those to
  their makers. If Chief makes one of them less safe than it is on its own, that's in scope.
