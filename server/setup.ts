// First-run setup: what the setup screen may run for the user (installing and signing in to
// Claude Code and Codex), and where those tools end up so Chief finds them. Imported first by the
// modules that start programs, so the PATH below is in place before anything runs.
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const CHIEF_HOME = process.env.CHIEF_HOME ? path.resolve(process.env.CHIEF_HOME) : path.join(os.homedir(), '.chief');
/** Where the setup screen installs Codex (npm's global folder would need admin rights, or be inside the app). */
export const TOOLS_DIR = path.join(CHIEF_HOME, 'tools');

/** Folders Chief also looks in for `claude`, `codex` and `node`: the Node running Chief (the one
 *  inside Chief.app, for the downloaded app), Codex installed by the setup screen, and where Claude
 *  Code's installer puts `claude`. A Mac app started from Finder gets a short PATH without them. */
export const extraPath = () => [path.dirname(process.execPath), path.join(TOOLS_DIR, 'bin'), path.join(os.homedir(), '.local', 'bin')];

export function withExtraPath(current = process.env.PATH ?? '') {
  const have = current.split(':').filter(Boolean);
  return [...have, ...extraPath().filter((d) => !have.includes(d))].join(':');
}
process.env.PATH = withExtraPath();

/** Everything the setup screen can ask for. Fixed commands only: nothing typed by anyone reaches the shell. */
export const ACTIONS = {
  'claude-install': { title: 'Install Claude Code', command: 'curl -fsSL https://claude.ai/install.sh | bash' },
  'claude-login': { title: 'Sign in to Claude', command: 'claude auth login' },
  'claude-update': { title: 'Update Claude Code', command: 'claude update' },
  'codex-install': { title: 'Install Codex', command: `npm install -g --prefix "${TOOLS_DIR}" @openai/codex@latest` },
  'codex-login': { title: 'Sign in to Codex', command: 'codex login' },
  'codex-update': { title: 'Update Codex', command: `npm install -g --prefix "${TOOLS_DIR}" @openai/codex@latest` },
  'devtools-install': { title: 'Install Apple’s command line tools (they include git, for undoing agents’ changes)', command: 'xcode-select --install' },
} as const;
export type SetupAction = keyof typeof ACTIONS;
export const isAction = (a: unknown): a is SetupAction => typeof a === 'string' && Object.hasOwn(ACTIONS, a);

/** Claude Code or Codex became ready (installed and signed in) since the last health check: the
 *  connectors on that account are worth looking for right away, not at the next half-hourly look. */
type Health = { installed?: boolean; loggedIn?: boolean; detail?: string };
export function newlyReady(before: Record<string, Health | undefined>, after: Record<string, Health | undefined>): boolean {
  const ready = (h?: Health) => !!h?.installed && !!h?.loggedIn;
  // The first check after Chief starts isn't a sign-in: Chief already looks for connectors then.
  return (['claude', 'codex'] as const).some((p) => before[p]?.detail !== 'checking…' && !ready(before[p]) && ready(after[p]));
}

/** The command as the setup screen shows it: one that also works when copied into your own
 *  Terminal. The tools Chief brings (its Node and npm) and installs (Codex) aren't on your shell's
 *  PATH, so the command says where they are. Claude's installer needs nothing of Chief's. */
export function shownCommand(action: SetupAction): string {
  const { command } = ACTIONS[action];
  if (action === 'claude-install' || action === 'devtools-install') return command;
  return `PATH="${extraPath()
    .map((d) => d.replace(/"/g, '\\"'))
    .join(':')}:$PATH" ${command}`;
}

/** Every step with the command to show for it (GET /api/setup/actions). */
export const shownActions = () => Object.fromEntries(Object.keys(ACTIONS).map((a) => [a, { title: ACTIONS[a as SetupAction].title, command: shownCommand(a as SetupAction) }]));

/** What runs in Terminal: the command, with Chief's PATH so it finds the same tools Chief does. */
export function terminalScript(action: SetupAction) {
  const p = extraPath()
    .map((d) => d.replace(/"/g, '\\"'))
    .join(':');
  return `clear; export PATH="${p}:$PATH"; echo "Chief: ${ACTIONS[action].title}"; echo; ${ACTIONS[action].command}`;
}

/** Open Terminal running the action's command, where the user sees it and can answer its prompts.
 *  Resolves with the command (shown on the setup screen either way). */
export function openInTerminal(action: SetupAction, run = !process.env.CHIEF_MOCK): Promise<{ command: string; opened: boolean; error?: string }> {
  const command = shownCommand(action);
  if (!run) return Promise.resolve({ command, opened: false });
  const script = terminalScript(action);
  return new Promise((resolve) =>
    execFile(
      'osascript',
      ['-e', 'on run argv', '-e', 'tell application "Terminal"', '-e', 'activate', '-e', 'do script (item 1 of argv)', '-e', 'end tell', '-e', 'end run', script],
      { timeout: 20_000 },
      (e) => resolve(e ? { command, opened: false, error: 'Couldn’t open Terminal. Open it yourself and run the command shown.' } : { command, opened: true }),
    ),
  );
}
