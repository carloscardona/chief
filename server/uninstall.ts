// Removing Chief from this Mac (Settings › General › Remove Chief). Dragging the app to the Trash
// leaves a lot behind: a login item, phone access through Tailscale, secrets in the Keychain, and
// Chief's folders. This undoes what Chief set up, in three ways the user picks from:
//   - keep:     remove the app and everything it runs or exposes, keep your data for a reinstall;
//   - takeaway: save playbooks, skills, chats and memory to Downloads first, then remove everything;
//   - all:      remove everything.
// Whichever is picked, what's running or exposed always goes (agents, phone access, Keychain
// secrets). Only Chief's own folders are ever removed, never a project folder, and they go to the
// Trash. It asks on the Mac's screen first, since programs on this Mac can call Chief's API too.
// The app does its own part (the login item, its settings, moving itself to the Trash) when it
// hears "removed" on its event stream.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { HOME, MOCK, bus, flush, haltWrites, state } from './store.ts';
import { BACKUPS } from './backup.ts';
import { forgetAll, usingKeychain } from './secrets.ts';
import { setServing, tailnet } from './tailnet.ts';
import { confirmOnMac } from './confirm.ts';
import { stopAgent } from './agents.ts';

export type RemoveMode = 'keep' | 'takeaway' | 'all';
export const MODES: RemoveMode[] = ['keep', 'takeaway', 'all'];

export interface RemoveItem {
  what: string;
  path?: string;
  bytes?: number;
  action: 'remove' | 'keep' | 'save';
  detail?: string;
}

/** Swappable in tests (and with CHIEF_TRASH / CHIEF_DOWNLOADS). */
export const where = {
  trash: process.env.CHIEF_TRASH || path.join(os.homedir(), '.Trash'),
  downloads: process.env.CHIEF_DOWNLOADS || path.join(os.homedir(), 'Downloads'),
  /** Time for stopped agents to wind down before their folder goes. */
  settleMs: 5_000,
};

const DATA_NAMES = ['.chief', '.chief-backups'];

/** The backups belong to this Chief: the real one's, or ones named for this copy. A test copy with
 *  its own data folder (CHIEF_HOME) but no CHIEF_BACKUPS would otherwise point at the real backups. */
export const ownBackups = () => !!process.env.CHIEF_BACKUPS || path.resolve(HOME) === path.join(os.homedir(), '.chief');

/** Whether a folder is one Chief may remove: its own data folder or backups, never your home, the
 *  disk or a folder that holds them. A test copy (in the temporary folder) counts as Chief's. */
export function removable(dir: string): boolean {
  const p = path.resolve(dir);
  const home = path.resolve(os.homedir());
  const tmp = fs.realpathSync(os.tmpdir());
  if (p === path.parse(p).root || p === home || home.startsWith(p + path.sep)) return false;
  let real = p;
  try {
    real = fs.realpathSync(p);
  } catch {
    return false;
  }
  return DATA_NAMES.includes(path.basename(real)) || real.startsWith(tmp + path.sep);
}

export function size(dir: string): number {
  let total = 0;
  let seen = 0;
  const walk = (d: string) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (++seen > 200_000) return;
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.isFile()) {
        try {
          total += fs.statSync(f).size;
        } catch {
          /* gone */
        }
      }
    }
  };
  walk(dir);
  return total;
}

const exists = (p: string) => fs.existsSync(p);
const day = () => new Date().toLocaleDateString('en-CA');
const takeawayDir = () => path.join(where.downloads, `Chief takeaway ${day()}`);

/** What a removal would do, for the screen that asks. */
export function removalPlan(mode: RemoveMode): RemoveItem[] {
  const goes = mode === 'keep' ? 'keep' : 'remove';
  const items: RemoveItem[] = [
    { what: 'The Chief app', action: 'remove', detail: process.env.CHIEF_MAC_APP === '1' ? 'moved to the Trash' : 'drag it to the Trash yourself' },
    { what: 'Starting at login', action: 'remove' },
    { what: 'Running agents', action: 'remove', detail: 'stopped' },
  ];
  if (tailnet.serving) items.push({ what: 'Phone access through Tailscale', action: 'remove', detail: 'turned off' });
  if (usingKeychain()) items.push({ what: 'Chief’s secrets in the Keychain (n8n tokens, bot and phone-alert keys)', action: 'remove', detail: 'deleted, can’t be undone' });
  if (mode === 'takeaway') items.push({ what: 'A takeaway: playbooks, skills, chats, memory', path: takeawayDir(), action: 'save' });
  if (exists(HOME))
    items.push({
      what: 'Your chats, projects, memory, playbooks, skills and track record',
      path: HOME,
      bytes: size(HOME),
      action: goes,
      detail: goes === 'remove' ? 'moved to the Trash' : 'kept for a reinstall',
    });
  if (ownBackups() && exists(BACKUPS)) items.push({ what: 'Daily backups', path: BACKUPS, bytes: size(BACKUPS), action: goes, detail: goes === 'remove' ? 'moved to the Trash' : 'kept' });
  items.push({ what: 'Your project folders and the files agents made in them', action: 'keep', detail: 'never touched' });
  return items;
}

/** Copy what's worth keeping to Downloads. Config files are left out: they hold no secrets, but
 *  nothing in them is useful without Chief. */
function saveTakeaway(): string {
  const dest = takeawayDir();
  fs.mkdirSync(dest, { recursive: true });
  for (const name of ['playbooks', 'skills', 'events', 'state.json', 'jobs.jsonl']) {
    const from = path.join(HOME, name);
    if (exists(from)) fs.cpSync(from, path.join(dest, name), { recursive: true });
  }
  if (state.memory?.length) fs.writeFileSync(path.join(dest, 'memory.md'), state.memory.map((m) => `- ${m}`).join('\n') + '\n');
  fs.writeFileSync(
    path.join(dest, 'README.txt'),
    'What Chief kept for you when it was removed:\n\n- memory.md: what Chief remembered about you\n- playbooks/ and skills/: how it did kinds of jobs, as Markdown\n- events/: every conversation and agent, one JSON line per message\n- state.json: projects, tasks, goals and the track record\n- jobs.jsonl: past jobs\n\nInstall Chief again and copy playbooks/ and skills/ into ~/.chief to use them again.\n',
  );
  return dest;
}

/** Move a folder to the Trash (a name that doesn't clash), or delete it if the Trash is on another disk. */
export function toTrash(dir: string, name = path.basename(dir).replace(/^\./, '')): 'trash' | 'deleted' {
  fs.mkdirSync(where.trash, { recursive: true });
  let dest = path.join(where.trash, `${name} ${day()}`);
  for (let i = 2; exists(dest); i++) dest = path.join(where.trash, `${name} ${day()} ${i}`);
  try {
    fs.renameSync(dir, dest);
    return 'trash';
  } catch (e: any) {
    if (e?.code !== 'EXDEV') throw e;
    fs.rmSync(dir, { recursive: true, force: true });
    return 'deleted';
  }
}

let removing = false;
/** For tests, which remove more than once in one run. */
export const resetRemoval = () => void (removing = false);

/** Remove Chief. Returns what was done, line by line. Asks on the Mac's screen first. */
export async function removeChief(mode: RemoveMode, typed: unknown): Promise<{ done: string[]; problems: string[]; demo?: boolean }> {
  if (!MODES.includes(mode)) throw new Error('Choose what to keep: keep, takeaway or all.');
  if (
    mode !== 'keep' &&
    String(typed ?? '')
      .trim()
      .toLowerCase() !== 'remove'
  )
    throw new Error('Type remove to confirm.');
  if (removing) throw new Error('Chief is already being removed.');
  const ask =
    mode === 'keep'
      ? 'Remove Chief from this Mac?\n\nThe app, starting at login, phone access and Chief’s Keychain secrets go. Your data in ~/.chief stays for a reinstall.'
      : `Remove Chief and ${mode === 'takeaway' ? 'its data (after saving a takeaway to Downloads)' : 'all its data'}?\n\nThe app, starting at login, phone access, Chief’s Keychain secrets, ~/.chief and its backups go. Your project folders aren’t touched.`;
  if (!(await confirmOnMac(ask, 'Remove'))) throw new Error('Not removed: it needs a yes on the Mac’s screen.');
  // The demo has nothing real to remove.
  if (MOCK) return { done: removalPlan(mode).map((i) => `${i.action === 'keep' ? 'Would keep' : i.action === 'save' ? 'Would save' : 'Would remove'}: ${i.what}`), problems: [], demo: true };
  removing = true;
  const done: string[] = [];
  const problems: string[] = [];
  const step = async (label: string, fn: () => unknown) => {
    try {
      const r = await fn();
      if (r !== false) done.push(typeof r === 'string' ? r : label);
    } catch (e: any) {
      problems.push(`${label}: ${e?.message ?? e}`);
    }
  };

  // What's running or exposed goes whatever was chosen.
  const busy = state.agents.filter((a) => a.status === 'running' || a.status === 'queued');
  for (const a of busy) await step(`Stopped ${a.name}`, () => stopAgent(a.id));
  if (busy.length) await new Promise((r) => setTimeout(r, where.settleMs));
  if (tailnet.serving) await step('Turned off phone access through Tailscale', () => setServing(false, Number(process.env.PORT) || 4477));
  await step('Deleted Chief’s secrets from the Keychain', () => (usingKeychain() ? `Deleted ${forgetAll()} secrets from the Keychain` : false));

  if (mode === 'takeaway') await step('Saved a takeaway', () => `Saved a takeaway to ${saveTakeaway()}`);
  flush();
  if (mode !== 'keep') {
    haltWrites();
    for (const dir of ownBackups() ? [HOME, BACKUPS] : [HOME]) {
      if (!exists(dir)) continue;
      if (!removable(dir)) {
        problems.push(`Left ${dir} in place: it isn’t one of Chief’s own folders`);
        continue;
      }
      await step(`Removed ${dir}`, () => (toTrash(dir) === 'trash' ? `Moved ${dir} to the Trash` : `Deleted ${dir}`));
    }
  } else done.push(`Kept your data in ${HOME}`);

  // The app removes itself and its login item when it hears this; without the app, the server stops.
  bus.emit('removed', { mode });
  if (process.env.CHIEF_MAC_APP !== '1') setTimeout(() => process.exit(0), 1_500).unref?.();
  return { done, problems };
}

export const uninstallRouter = express.Router({ caseSensitive: true });
const json = (fn: (req: express.Request) => unknown) => async (req: express.Request, res: express.Response) => {
  try {
    res.json((await fn(req)) ?? { ok: true });
  } catch (e: any) {
    res.status(400).json({ error: e?.message ?? String(e) });
  }
};
uninstallRouter.get(
  '/uninstall',
  json((req) => {
    const mode = String(req.query.mode ?? 'keep') as RemoveMode;
    if (!MODES.includes(mode)) throw new Error('mode is keep, takeaway or all');
    return { items: removalPlan(mode), macApp: process.env.CHIEF_MAC_APP === '1' };
  }),
);
uninstallRouter.post(
  '/uninstall',
  json((req) => removeChief(req.body?.mode, req.body?.confirm)),
);
