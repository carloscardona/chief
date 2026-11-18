// Getting Chief's attention when you aren't looking at it. Everything goes out through the bus
// ('notify'), so other channels (a phone bridge, say) can listen in; this file adds the macOS banner.
import { execFile } from 'node:child_process';
import { bus, state } from './store.ts';

export interface Notice {
  title: string;
  body: string;
  /** reminder / scheduled: things the user asked to be told about. update: Chief reporting on agents. */
  reason: 'reminder' | 'scheduled' | 'update' | 'approval' | 'limit';
  /** Where tapping the notification should open. */
  url?: string;
}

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

export function notify(n: Notice) {
  const body = plain(n.body);
  const clipped = body.length > 240 ? body.slice(0, 239) + '…' : body;
  // Every channel gets it; each applies its own setting.
  bus.emit('notify', { ...n, body: clipped });
  if (!(n.reason === 'approval' ? state.settings.notifications !== 'off' : wanted(state.settings.notifications, n.reason)) || process.platform !== 'darwin' || state.mock) return;
  // Pass the text as arguments, never inside the script, so nothing in it can be read as AppleScript.
  execFile(
    'osascript',
    ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv) sound name "Glass"', '-e', 'end run', n.title, clipped],
    () => {},
  );
}
