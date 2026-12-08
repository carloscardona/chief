// Agents on Cline's free models. Chief installs a pinned copy of Cline's command-line agent (only the
// program for this Mac) and runs `cline --acp`, which server/acp.ts drives like any agent over the
// Agent Client Protocol. Cline needs a free Cline account: signing in goes through ACP itself
// (server/acp.ts › sign-in) and is kept in Chief's folder, not the user's ~/.cline.
//
// What keeps it safe (each one checked, not assumed):
// - Every step asks: `--auto-approve false`, and server/acp.ts turns Cline's auto_approve option off
//   in every session and refuses the turn unless Cline reports it off.
// - Free models only: anything else bills the account (isFreeClineModel).
// - No hub left running: sessions stay inside the program (CLINE_SESSION_BACKEND_MODE=local);
//   otherwise Cline starts a server that outlives the agent, out of Chief's reach.
// - No hooks or plugins: Cline runs them from the project's .cline folder and ~/Documents/Cline
//   without asking, and has no setting to stop that. So a turn doesn't start where there are any
//   (folderProblem), and the agent is never allowed to write them (clineTool's guard below).
// - No sub-agents or questions (shared/cline.ts refuses them).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLINE_VERSION, clineModels, clineSignInLink, clineTool, isFreeClineModel } from '../shared/cline.ts';
import type { AcpToolCall, ChiefCall } from '../shared/acp.ts';
import type { AcpAgent } from './acp.ts';
import { HOME } from './store.ts';
import { workerEnv } from './workerEnv.ts';
import { npmInstall } from './acpInstall.ts';

const ROOT = path.join(HOME, 'cline');
const PKG_DIR = path.join(ROOT, CLINE_VERSION);
/** Cline's own folder (its ~/.cline): the sign-in, sessions, logs. */
const CLINE_HOME = path.join(ROOT, 'home');
const platformPkg = () => `@cline/cli-${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`;

/** The installed program, or '' when it isn't set up. CHIEF_CLINE_BIN points at another copy
 *  (tests use a stand-in). */
export function clineBin(): string {
  if (process.env.CHIEF_CLINE_BIN) return process.env.CHIEF_CLINE_BIN;
  const bin = path.join(PKG_DIR, 'node_modules', ...platformPkg().split('/'), 'bin', 'cline');
  return fs.existsSync(bin) ? bin : '';
}

/** The environment Cline runs in: an agent's (none of Chief's or the providers' keys, so no
 *  CLINE_API_KEY either), its folder in Chief's, sessions kept in its own process. */
export function clineEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...workerEnv([], from), CLINE_DIR: CLINE_HOME, CLINE_SESSION_BACKEND_MODE: 'local' };
}

/** Folders where Cline would load hooks or plugins: code it runs without asking. */
const EXTENSION_DIRS = [
  ['.cline', 'hooks'],
  ['.cline', 'plugins'],
  ['.clinerules', 'hooks'],
  ['.agents', 'plugins'],
];
const hasFiles = (dir: string) => {
  try {
    return fs.readdirSync(dir).some((f) => !f.startsWith('.'));
  } catch {
    return false;
  }
};

/** Why Cline can't start a turn in this folder, or null. Cline looks in the project and the folders
 *  above it, and in ~/Documents/Cline. */
export function folderProblem(cwd: string, home = os.homedir()): string | null {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    for (const parts of EXTENSION_DIRS) {
      const p = path.join(dir, ...parts);
      if (hasFiles(p)) return `Cline would run the hooks or plugins in ${p} without asking, so Chief doesn’t start it here. Remove them, or use another provider.`;
    }
    if (dir === path.dirname(dir)) break;
  }
  for (const d of ['Hooks', 'Plugins']) {
    const p = path.join(home, 'Documents', 'Cline', d);
    if (hasFiles(p)) return `Cline would run the hooks or plugins in ${p} without asking, so Chief doesn’t start it. Move them out of that folder, or use another provider.`;
  }
  return null;
}

/** Writing hooks or plugins would make the next turn run them unasked: never allowed, by a file
 *  step or by a command that names one of those folders. */
const EXTENSION_TEXT = /\.cline(rules)?[\\/]+(hooks|plugins)|\.agents[\\/]+plugins|Documents[\\/]+Cline/i;
const writesExtension = (s: { tool: string; input: Record<string, unknown> }) =>
  (['Write', 'Edit'].includes(s.tool) && EXTENSION_TEXT.test(String(s.input.file_path ?? ''))) || (s.tool === 'Bash' && EXTENSION_TEXT.test(String(s.input.command ?? '')));
const guardedTool = (t: AcpToolCall): ChiefCall => {
  const call = clineTool(t);
  return [call, ...(call.parts ?? [])].some(writesExtension) ? { ...call, fixed: 'refuse' } : call;
};

export const CLINE: AcpAgent = {
  id: 'cline',
  name: 'Cline',
  bin: clineBin,
  args: ['--acp', '--auto-approve', 'false'],
  env: () => clineEnv(),
  install: () => npmInstall('Cline', PKG_DIR, `${platformPkg()}@${CLINE_VERSION}`, clineBin),
  toChief: guardedTool,
  models: clineModels,
  modelAllowed: isFreeClineModel,
  approvalOption: 'auto_approve',
  folderProblem,
  signIn: { method: 'cline', link: clineSignInLink },
  abilities: 'You can read web pages.',
  modelsWord: 'free models',
  ready: (n) => `${n} free models`,
  probeDir: () => {
    const dir = path.join(ROOT, 'probe');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  },
};
