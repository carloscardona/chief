// Resetting Chief (Settings › General › Reset Chief): back to how it was the day it was installed.
// Everything it did and learned goes: chats, projects, tasks, goals, memory, playbooks, skills,
// schedules, the track record, spending, and the files agents made in its workspaces. The one
// choice is whether keys and settings stay:
//   - keep: AI-account keys, connectors, n8n, bots, web search, phone pairing and every setting
//           stay, so Chief starts empty but ready to work;
//   - all:  those go too (with Chief's Keychain secrets and phone access), and the setup screen
//           shows again, as on a new install.
// The old folder goes to the Trash whole (named "chief before reset <date>"), so a reset by
// mistake can be undone until the Trash is emptied; the daily backups stay too. It asks on the
// Mac's screen first, like Remove Chief. Afterwards the server stops, and the Mac app starts it
// again on the fresh folder.
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { HOME, MOCK, WORKSPACES, flush, haltWrites, state } from './store.ts';
import { BACKUPS } from './backup.ts';
import { forgetAll, usingKeychain } from './secrets.ts';
import { setServing, tailnet } from './tailnet.ts';
import { confirmOnMac } from './confirm.ts';
import { stopAgent } from './agents.ts';
import { ownBackups, removable, size, toTrash, where, type RemoveItem } from './uninstall.ts';

export type ResetMode = 'keep' | 'all';
export const RESET_MODES: ResetMode[] = ['keep', 'all'];

/** The files that hold keys and settings (besides the settings in state.json). Each is small. */
export const KEPT_FILES = [
  'openrouter.json',
  'openrouter-models.json',
  'stav.json',
  'stav-models.json',
  'n8n.json',
  'bot.json',
  'bot-webhook.json',
  'push.json',
  'search.json',
  'browser.json',
  'connectors.json',
  'claude-connectors.json',
];

/** Swappable in tests: what happens once the folder is reset. */
export const after = {
  restart: () => void setTimeout(() => process.exit(0), 1_200).unref?.(),
};

const exists = (p: string) => fs.existsSync(p);

/** What a reset would do, for the screen that asks. */
export function resetPlan(mode: ResetMode): RemoveItem[] {
  const keep = mode === 'keep';
  const ws = exists(WORKSPACES) ? size(WORKSPACES) : 0;
  const all = exists(HOME) ? size(HOME) : 0;
  const items: RemoveItem[] = [];
  const busy = state.agents.filter((a) => a.status === 'running' || a.status === 'queued').length;
  if (busy) items.push({ what: `Running agents (${busy})`, action: 'remove', detail: 'stopped' });
  items.push(
    { what: 'Chats, projects, tasks, goals, memory, playbooks, skills, schedules, track record and spending', path: HOME, bytes: all - ws, action: 'remove', detail: 'moved to the Trash' },
    { what: 'Files agents made in Chief’s workspaces (uploads, outputs, project work)', path: WORKSPACES, bytes: ws, action: 'remove', detail: 'moved to the Trash' },
    {
      what: 'Keys (AI accounts, n8n, bots, web search), connectors, phone pairing and all settings',
      action: keep ? 'keep' : 'remove',
      detail: keep ? 'Chief starts empty but ready to work' : 'the setup screen shows again',
    },
  );
  if (!keep && usingKeychain()) items.push({ what: 'Chief’s secrets in the Keychain', action: 'remove', detail: 'deleted, can’t be undone' });
  if (!keep && tailnet.serving) items.push({ what: 'Phone access through Tailscale', action: 'remove', detail: 'turned off' });
  if (ownBackups() && exists(BACKUPS)) items.push({ what: 'Daily backups', path: BACKUPS, action: 'keep', detail: 'so you can still go back' });
  items.push({ what: 'Project folders outside Chief, and your Claude and Codex sign-ins', action: 'keep', detail: 'never touched' });
  return items;
}

let resetting = false;
/** For tests, which reset more than once in one run. */
export const allowAnotherReset = () => void (resetting = false);

/** Reset Chief. Returns what was done, line by line. Asks on the Mac's screen first. */
export async function resetChief(mode: ResetMode, typed: unknown): Promise<{ done: string[]; problems: string[]; demo?: boolean }> {
  if (!RESET_MODES.includes(mode)) throw new Error('Choose whether to keep keys and settings: keep or all.');
  if (
    String(typed ?? '')
      .trim()
      .toLowerCase() !== 'reset'
  )
    throw new Error('Type reset to confirm.');
  if (resetting) throw new Error('Chief is already being reset.');
  const ask =
    mode === 'keep'
      ? 'Reset Chief?\n\nChats, projects, goals, memory, playbooks, skills, spending and the files in Chief’s workspaces go to the Trash. Your keys and settings stay.'
      : 'Reset Chief completely?\n\nChats, projects, goals, memory, playbooks, skills, spending, the files in Chief’s workspaces, and your keys and settings go. Keychain secrets can’t be brought back.';
  if (!(await confirmOnMac(ask, 'Reset'))) throw new Error('Not reset: it needs a yes on the Mac’s screen.');
  if (MOCK) return { done: resetPlan(mode).map((i) => `${i.action === 'keep' ? 'Would keep' : 'Would remove'}: ${i.what}`), problems: [], demo: true };
  if (!removable(HOME)) throw new Error(`Not reset: ${HOME} isn’t one of Chief’s own folders.`);
  resetting = true;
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

  const busy = state.agents.filter((a) => a.status === 'running' || a.status === 'queued');
  for (const a of busy) await step(`Stopped ${a.name}`, () => stopAgent(a.id));
  if (busy.length) await new Promise((r) => setTimeout(r, where.settleMs));
  if (mode === 'all') {
    if (tailnet.serving) await step('Turned off phone access through Tailscale', () => setServing(false, Number(process.env.PORT) || 4477));
    await step('Deleted Chief’s secrets from the Keychain', () => (usingKeychain() ? `Deleted ${forgetAll()} secrets from the Keychain` : false));
  }

  // What stays is read before the folder moves, so it survives even if the Trash is on another disk.
  flush();
  const kept: { name: string; data: Buffer; mode: number }[] = [];
  if (mode === 'keep')
    for (const name of KEPT_FILES) {
      const f = path.join(HOME, name);
      if (exists(f)) kept.push({ name, data: fs.readFileSync(f), mode: fs.statSync(f).mode & 0o777 });
    }
  const settings = mode === 'keep' ? JSON.stringify({ settings: state.settings }, null, 2) : '';
  haltWrites();

  try {
    const how = toTrash(HOME, 'chief before reset');
    done.push(how === 'trash' ? 'Moved everything Chief had to the Trash, as “chief before reset”' : `Deleted ${HOME}`);
  } catch (e: any) {
    // Nothing was moved, so nothing is lost: Chief carries on as it was.
    resetting = false;
    throw new Error(`Not reset: ${HOME} couldn’t be moved to the Trash (${e?.message ?? e}).`);
  }
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  if (mode === 'keep') {
    for (const k of kept) fs.writeFileSync(path.join(HOME, k.name), k.data, { mode: k.mode });
    fs.writeFileSync(path.join(HOME, 'state.json'), settings, { mode: 0o600 });
    done.push('Kept your keys and settings');
  }

  // Chief starts again on the empty folder: the Mac app restarts the server when it stops.
  after.restart();
  return { done, problems };
}

export const resetRouter = express.Router({ caseSensitive: true });
const json = (fn: (req: express.Request) => unknown) => async (req: express.Request, res: express.Response) => {
  try {
    res.json((await fn(req)) ?? { ok: true });
  } catch (e: any) {
    res.status(400).json({ error: e?.message ?? String(e) });
  }
};
resetRouter.get(
  '/reset',
  json((req) => {
    const mode = String(req.query.mode ?? 'keep') as ResetMode;
    if (!RESET_MODES.includes(mode)) throw new Error('mode is keep or all');
    return { items: resetPlan(mode), macApp: process.env.CHIEF_MAC_APP === '1' };
  }),
);
resetRouter.post(
  '/reset',
  json((req) => resetChief(req.body?.mode, req.body?.confirm)),
);
