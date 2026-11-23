// Snapshots of each project folder, taken before and after every worker turn, so an agent's file
// changes can be listed and undone. Each folder gets its own git history under
// ~/.chief/checkpoints, never inside the folder: a project that is your own repository keeps a
// clean history, and nothing is added to folders that aren't repositories.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { FileChange } from '../shared/types.ts';
import { HOME } from './store.ts';

const ROOT = path.join(HOME, 'checkpoints');
const TIMEOUT_MS = 60_000;
/** Bulky things agents regenerate; snapshotting them makes every turn slow for nothing. */
const EXCLUDE = ['node_modules/', '.venv/', 'venv/', '__pycache__/', '.DS_Store', '.next/', '.nuxt/', '.cache/', '.turbo/', 'target/', '.gradle/', '*.pyc'];
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

let gitOk = false;

/** This Mac has no git yet (it comes with Apple's command line developer tools). */
export class NoGit extends Error {
  constructor() {
    super('git is not installed');
  }
}

const runs = (cmd: string, args: string[]) => new Promise<boolean>((r) => execFile(cmd, args, { timeout: 10_000 }, (e) => r(!e)));
/** Whether git can run. On a Mac without the developer tools, /usr/bin/git only offers to install
 *  them (a dialog), so ask xcode-select first. Only a yes is remembered: installing them later
 *  works without restarting Chief. */
export async function hasGit(): Promise<boolean> {
  if (!gitOk) gitOk = (process.platform !== 'darwin' || (await runs('xcode-select', ['-p']))) && (await runs('git', ['--version']));
  return gitOk;
}

function git(gitDir: string, workTree: string, args: string[], timeout = TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['--git-dir', gitDir, '--work-tree', workTree, '-c', 'core.quotepath=off', '-c', 'core.autocrlf=false', '-c', 'user.name=Chief', '-c', 'user.email=chief@localhost', ...args],
      { timeout, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } },
      (e, out, err) => (e ? reject(new Error(String(err || e.message).trim())) : resolve(String(out))),
    );
  });
}

/** One queue per folder: snapshots and restores of the same folder never overlap. */
const queues = new Map<string, Promise<unknown>>();
function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  queues.set(key, run);
  return run;
}

function repoFor(workTree: string) {
  const real = fs.realpathSync(workTree);
  const name = `${path
    .basename(real)
    .replace(/[^\w.-]/g, '_')
    .slice(0, 40)}-${createHash('sha1').update(real).digest('hex').slice(0, 10)}.git`;
  return { gitDir: path.join(ROOT, name), workTree: real };
}

async function ensure(gitDir: string, workTree: string) {
  if (!(await hasGit())) throw new NoGit();
  if (!fs.existsSync(path.join(gitDir, 'HEAD'))) {
    fs.mkdirSync(ROOT, { recursive: true });
    await git(gitDir, workTree, ['init', '-q']);
    await git(gitDir, workTree, ['config', 'gc.auto', '256']);
    fs.mkdirSync(path.join(gitDir, 'info'), { recursive: true });
    fs.writeFileSync(path.join(gitDir, 'info', 'exclude'), EXCLUDE.join('\n') + '\n');
  }
}

/** Record the folder as it is now. Returns the snapshot id (reused when nothing changed). */
export function snapshot(folder: string, label: string): Promise<string> {
  const { gitDir, workTree } = repoFor(folder);
  return serial(gitDir, async () => {
    await ensure(gitDir, workTree);
    await git(gitDir, workTree, ['add', '-A', '--ignore-errors', '.']).catch(async (e) => {
      // A file vanished or can't be read mid-snapshot: record what we can.
      if (!/warning|error: open|unable to index/i.test(e.message)) throw e;
    });
    const head = (await git(gitDir, workTree, ['rev-parse', '-q', '--verify', 'HEAD']).catch(() => '')).trim();
    if (head) {
      const dirty = await git(gitDir, workTree, ['diff', '--cached', '--quiet']).then(
        () => false,
        () => true,
      );
      if (!dirty) return head;
    }
    await git(gitDir, workTree, ['commit', '-q', '--no-verify', '--allow-empty', '-m', label]);
    return (await git(gitDir, workTree, ['rev-parse', 'HEAD'])).trim();
  });
}

/** Files that differ between two snapshots. */
export function changes(folder: string, from: string, to: string): Promise<FileChange[]> {
  const { gitDir, workTree } = repoFor(folder);
  return serial(gitDir, async () => {
    const out = await git(gitDir, workTree, ['diff', '--no-renames', '--name-status', '-z', from || EMPTY_TREE, to]);
    const parts = out.split('\0').filter(Boolean);
    const list: FileChange[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const s = parts[i][0];
      list.push({ path: parts[i + 1], status: s === 'A' ? 'added' : s === 'D' ? 'deleted' : 'modified' });
    }
    return list;
  });
}

/** What changed between two snapshots, for an agent taking over: the file list, then the diff,
 *  together under `max` characters. */
export function summary(folder: string, from: string, to: string, max = 8000): Promise<string> {
  const { gitDir, workTree } = repoFor(folder);
  return serial(gitDir, async () => {
    const stat = (await git(gitDir, workTree, ['diff', '--no-renames', '--stat=100', from || EMPTY_TREE, to])).trim();
    if (!stat) return '';
    const room = max - stat.length - 80;
    if (room < 500) return stat.length > max ? stat.slice(0, max - 40) + '\n… (file list cut)' : stat;
    const diff = await git(gitDir, workTree, ['diff', '--no-renames', '--no-color', '-U1', from || EMPTY_TREE, to]);
    return `${stat}\n\n${diff.length > room ? diff.slice(0, room) + `\n… (diff cut: ${diff.length - room} more characters; read the files themselves)` : diff}`;
  });
}

/** The diff of one file between two snapshots, for the drawer. */
export function fileDiff(folder: string, from: string, to: string, file: string): Promise<string> {
  const { gitDir, workTree } = repoFor(folder);
  return serial(gitDir, async () => {
    const out = await git(gitDir, workTree, ['diff', '--no-renames', '--no-color', '-U3', from || EMPTY_TREE, to, '--', file]);
    return out.length > 60_000 ? out.slice(0, 60_000) + '\n… (diff truncated)' : out;
  });
}

/** Put `files` back the way they were in snapshot `to`: rewrite those that existed there and
 *  delete those that didn't. Other files are left alone. */
export function restore(folder: string, to: string, files: string[]): Promise<number> {
  const { gitDir, workTree } = repoFor(folder);
  return serial(gitDir, async () => {
    const existed = new Set((await git(gitDir, workTree, ['ls-tree', '-r', '-z', '--name-only', to, '--', ...files]).catch(() => '')).split('\0').filter(Boolean));
    const back = files.filter((f) => existed.has(f));
    const gone = files.filter((f) => !existed.has(f));
    for (let i = 0; i < back.length; i += 200) await git(gitDir, workTree, ['checkout', to, '--', ...back.slice(i, i + 200)]);
    for (const f of gone) {
      const abs = path.join(workTree, f);
      if (!abs.startsWith(workTree + path.sep)) continue;
      fs.rmSync(abs, { force: true });
      // Tidy folders the agent created that are now empty.
      for (let dir = path.dirname(abs); dir.startsWith(workTree + path.sep); dir = path.dirname(dir)) {
        try {
          fs.rmdirSync(dir);
        } catch {
          break;
        }
      }
    }
    return back.length + gone.length;
  });
}
