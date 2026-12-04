// Getting Chief's attention when you aren't looking at it. Everything goes out through the bus
// ('notify'), so other channels (a phone bridge, say) can listen in; this file adds the macOS banner.
import { execFile } from 'node:child_process';
import { bus, changed, state } from './store.ts';

export interface Notice {
  title: string;
  body: string;
  /** reminder / scheduled: things the user asked to be told about. update: Chief reporting on agents. */
  reason: 'reminder' | 'scheduled' | 'update' | 'approval' | 'limit';
  /** Where tapping the notification should open. */
  url?: string;
  /** Approval notices: which approval, so the Mac app's Approve/Decline buttons can answer it. */
  approvalId?: string;
  /** Chief's answer to a bot: the bot gets that through the webhook already, not as a notification. */
  fromBot?: boolean;
}

let macApp = () => false;
/** The Mac app shows notifications itself while it's connected. */
export const setMacAppCheck = (fn: () => boolean) => (macApp = fn);

const plain = (s: string) =>
  s
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#*_`>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Whether a notification setting lets this kind of notice through. */
export const wanted = (mode: 'all' | 'scheduled' | 'off', reason: Notice['reason']) => mode === 'all' || (mode === 'scheduled' && reason !== 'update');
// Approvals always come through unless notifications are off: an agent is waiting.

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
/** Inside the quiet-hours window (which may run past midnight). */
export function inQuietHours(now = new Date()): boolean {
  const q = state.settings.quietHours;
  if (!q?.on) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  const from = minutes(q.from);
  const to = minutes(q.to);
  return from === to ? false : from < to ? t >= from && t < to : t >= from || t < to;
}

/** During quiet hours, hold a notice for the summary. Reminders always go off (the user set their time);
 *  approvals too, unless they chose to hold them. */
function holdForQuiet(n: Notice, now = new Date()): boolean {
  if (!inQuietHours(now) || n.reason === 'reminder') return false;
  if (n.reason === 'approval' && state.settings.quietHours.approvals === 'through') return false;
  state.quietHeld = [...state.quietHeld, { title: n.title, body: plain(n.body).slice(0, 200), reason: n.reason, at: now.getTime(), url: n.url }].slice(-50);
  changed();
  return true;
}

/** When quiet hours end, what was held arrives as one notification. */
export function flushQuiet(now = new Date()) {
  if (inQuietHours(now) || !state.quietHeld.length) return;
  const held = state.quietHeld;
  state.quietHeld = [];
  changed();
  const approvals = held.filter((h) => h.reason === 'approval').length;
  const titles = [...new Set(held.map((h) => h.title))];
  send({
    title: `While quiet hours were on: ${held.length} update${held.length > 1 ? 's' : ''}`,
    body: `${approvals ? `${approvals} step${approvals > 1 ? 's' : ''} waited for your OK (check the approvals inbox). ` : ''}${titles.slice(0, 6).join('; ')}${titles.length > 6 ? `; and ${titles.length - 6} more` : ''}`,
    reason: 'scheduled',
    url: approvals ? '/?approvals' : '/',
  });
}
setInterval(() => flushQuiet(), 60_000).unref();

export function notify(n: Notice) {
  if (holdForQuiet(n)) return;
  send(n);
}

/** Out to every channel now (quiet hours already decided). */
function send(n: Notice) {
  const body = plain(n.body);
  const clipped = body.length > 240 ? body.slice(0, 239) + '…' : body;
  // Whether this Mac shows it, by the desktop notification setting (the Mac app goes by this too).
  const desktop = n.reason === 'approval' ? state.settings.notifications !== 'off' : wanted(state.settings.notifications, n.reason);
  // Every channel gets it; each applies its own setting.
  bus.emit('notify', { ...n, body: clipped, desktop });
  if (!desktop || process.platform !== 'darwin' || state.mock || macApp()) return;
  // Pass the text as arguments, never inside the script, so nothing in it can be read as AppleScript.
  execFile('osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv) sound name "Glass"', '-e', 'end run', n.title, clipped], () => {});
}
