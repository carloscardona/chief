// A daily copy of what Chief can't rebuild: its state (projects, tasks, agents, schedules,
// settings), its configs, playbooks, agent transcripts, and each project's NOTEBOOK.md. Kept
// outside ~/.chief (in ~/.chief-backups, or CHIEF_BACKUPS), the last 7 days. The configs hold
// tokens and keys, so the folder is private to this Mac's user (700, files 600). Project folders
// themselves aren't copied: they're the agents' work, which can be large.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HOME, flush, state } from './store.ts';

export const BACKUPS = process.env.CHIEF_BACKUPS || path.join(os.homedir(), '.chief-backups');
const KEEP = 7;
const CONFIGS = ['state.json', 'n8n.json', 'bot.json', 'bot-webhook.json', 'browser.json', 'push.json', 'search.json', 'jobs.jsonl'];
const day = (t = Date.now()) => new Date(t).toLocaleDateString('en-CA');

function copyFile(from: string, to: string) {
  fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
  fs.copyFileSync(from, to);
  fs.chmodSync(to, 0o600);
}

function copyDir(from: string, to: string) {
  let names: string[] = [];
  try {
    names = fs.readdirSync(from);
  } catch {
    return;
  }
  for (const n of names) {
    const src = path.join(from, n);
    const st = fs.lstatSync(src);
    if (st.isDirectory()) copyDir(src, path.join(to, n));
    else if (st.isFile()) copyFile(src, path.join(to, n));
  }
}

/** Make today's backup if there isn't one yet. Returns its folder, or null if it already existed. */
export function backupNow(force = false): string | null {
  fs.mkdirSync(BACKUPS, { recursive: true, mode: 0o700 });
  fs.chmodSync(BACKUPS, 0o700);
  const dest = path.join(BACKUPS, day());
  if (fs.existsSync(dest) && !force) return null;
  // Write into a temporary folder, then rename: a half-made backup never looks complete.
  const tmp = `${dest}.partial`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { mode: 0o700 });
  flush();
  for (const f of CONFIGS) {
    const src = path.join(HOME, f);
    if (fs.existsSync(src)) copyFile(src, path.join(tmp, f));
  }
  copyDir(path.join(HOME, 'playbooks'), path.join(tmp, 'playbooks'));
  copyDir(path.join(HOME, 'events'), path.join(tmp, 'events'));
  const index: string[] = [];
  for (const p of state.projects) {
    const nb = path.join(p.path, 'NOTEBOOK.md');
    if (!fs.existsSync(nb)) continue;
    const name = `${path.basename(p.path)}.md`;
    copyFile(nb, path.join(tmp, 'notebooks', name));
    index.push(`${name}\t${nb}`);
  }
  if (index.length) fs.writeFileSync(path.join(tmp, 'notebooks', 'WHERE.tsv'), index.join('\n') + '\n', { mode: 0o600 });
  fs.writeFileSync(
    path.join(tmp, 'README.txt'),
    `Chief backup from ${new Date().toString()}.\nTo restore: stop Chief, copy state.json and the other files back into ${HOME}, and each notebook back to the path in notebooks/WHERE.tsv.\n`,
    { mode: 0o600 },
  );
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(tmp, dest);
  prune();
  return dest;
}

/** Keep the newest KEEP daily backups. */
function prune() {
  const days = fs
    .readdirSync(BACKUPS)
    .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n))
    .sort();
  for (const old of days.slice(0, Math.max(0, days.length - KEEP))) fs.rmSync(path.join(BACKUPS, old), { recursive: true, force: true });
}

export function startBackups() {
  const run = () => {
    try {
      const made = backupNow();
      if (made) console.log(`[chief] backup: ${made}`);
    } catch (e: any) {
      console.log(`[chief] backup failed: ${e?.message ?? e}`);
    }
  };
  // Once a minute after start (state settles first), then hourly: a new day gets a new backup.
  setTimeout(run, 60_000).unref();
  setInterval(run, 3_600_000).unref();
}
