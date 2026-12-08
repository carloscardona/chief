// Agents on OpenCode's free models. OpenCode lets only its own program use them, so Chief installs a
// pinned copy of that program (shared/opencode.ts has the version) and runs `opencode acp`, which
// server/acp.ts drives like any agent over the Agent Client Protocol. No account or key: OpenCode
// gives its free tier a key of its own. This file is OpenCode's entry: where the program is, how it's
// installed, and the environment it runs in.
//
// OpenCode allows everything by default; here every step asks (opencodeConfig) and the project
// folder's own OpenCode settings and plugins are switched off, so Chief's rules decide each step. It
// keeps its database and caches in Chief's folder, not the user's home.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { OPENCODE_VERSION, chiefTool, modelsFrom, opencodeConfig } from '../shared/opencode.ts';
import type { AcpAgent } from './acp.ts';
import { HOME } from './store.ts';
import { workerEnv } from './workerEnv.ts';

const ROOT = path.join(HOME, 'opencode');
const PKG_DIR = path.join(ROOT, OPENCODE_VERSION);
/** OpenCode's own database, caches and logs (its XDG folders). */
const DATA = path.join(ROOT, 'data');
const platformPkg = () => `@opencode/cli-${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`;

/** The installed program, or '' when it isn't set up. CHIEF_OPENCODE_BIN points at another copy
 *  (tests use a stand-in). */
export function opencodeBin(): string {
  if (process.env.CHIEF_OPENCODE_BIN) return process.env.CHIEF_OPENCODE_BIN;
  const bin = path.join(PKG_DIR, 'node_modules', ...platformPkg().split('/'), 'bin', 'opencode');
  return fs.existsSync(bin) ? bin : '';
}

/** The environment OpenCode runs in: an agent's (none of Chief's or the providers' keys), its data
 *  in Chief's folder, Chief's settings, and none of the project folder's own settings or plugins. */
export function opencodeEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const x = (d: string) => path.join(DATA, d);
  return {
    ...workerEnv([], from),
    XDG_CONFIG_HOME: x('config'),
    XDG_DATA_HOME: x('data'),
    XDG_STATE_HOME: x('state'),
    XDG_CACHE_HOME: x('cache'),
    OPENCODE_CONFIG_CONTENT: JSON.stringify(opencodeConfig()),
    OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    // Not Claude Code's instructions and skills from the user's own ~/.claude: Chief gives its own.
    OPENCODE_DISABLE_CLAUDE_CODE: '1',
  };
}

// ---- Installing: npm, from the Node Chief runs on, into Chief's folder. Only the program for this
// Mac is fetched (npm skips the other platforms' packages), and no install scripts run.
let installing: Promise<string> | null = null;
export function installOpenCode(): Promise<string> {
  installing ??= new Promise<string>((resolve, reject) => {
    fs.mkdirSync(PKG_DIR, { recursive: true });
    fs.writeFileSync(path.join(PKG_DIR, 'package.json'), JSON.stringify({ name: 'chief-opencode', private: true }));
    const nodeDir = path.dirname(process.execPath);
    const env = { ...workerEnv([]), PATH: `${nodeDir}:${process.env.PATH ?? '/usr/bin:/bin'}` };
    execFile(
      'npm',
      ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--save-exact', `@opencode/cli@${OPENCODE_VERSION}`],
      { cwd: PKG_DIR, env, timeout: 600_000, maxBuffer: 4 << 20 },
      (err, _out, errOut) => {
        const bin = opencodeBin();
        if (err || !bin)
          return reject(
            new Error(
              `Couldn’t download OpenCode: ${String(errOut || err?.message || 'not found after installing')
                .trim()
                .slice(-400)}`,
            ),
          );
        resolve(bin);
      },
    );
  }).finally(() => (installing = null));
  return installing;
}

export const OPENCODE: AcpAgent = {
  id: 'opencode',
  name: 'OpenCode',
  bin: opencodeBin,
  args: ['acp'],
  env: () => opencodeEnv(),
  install: installOpenCode,
  toChief: chiefTool,
  models: modelsFrom,
  abilities: 'You can read web pages but not search the web.',
  modelsWord: 'free models',
  ready: (n) => `${n} free models, no account needed`,
  probeDir: () => {
    const dir = path.join(ROOT, 'probe');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  },
};
