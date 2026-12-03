// Codex's `exec --json` output doesn't say how much of the plan is used, but Codex writes it to its
// session file after each answer: $CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl,
// a `token_count` event carrying `rate_limits`. Chief reads the last one after each Codex turn.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexWindows } from '../shared/usage.ts';
import type { UsageWindow } from '../shared/types.ts';

/** Enough of the file's end to hold the last answer's events. */
const TAIL_BYTES = 512 * 1024;
/** How many days back to look for a resumed thread's file. */
const DAYS_BACK = 14;

const codexHome = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const pad = (n: number) => String(n).padStart(2, '0');

/** The session file for a thread: today's folder first (and the days either side, for time zones),
 *  then further back for a thread that was resumed. */
export function findRollout(threadId: string, home = codexHome(), now = Date.now()): string | null {
  if (!/^[\w-]{8,80}$/.test(threadId)) return null;
  const root = path.join(home, 'sessions');
  for (let d = -1; d <= DAYS_BACK; d++) {
    const t = new Date(now - d * 86_400_000);
    const dir = path.join(root, String(t.getFullYear()), pad(t.getMonth() + 1), pad(t.getDate()));
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    const hit = names.filter((n) => n.startsWith('rollout-') && n.endsWith('.jsonl') && n.includes(threadId)).sort();
    if (hit.length) return path.join(dir, hit[hit.length - 1]);
  }
  return null;
}

/** The last rate-limit reading in a session file, or none. */
export function lastRateLimits(file: string): UsageWindow[] {
  let text: string;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"rate_limits"')) continue;
    let j: any;
    try {
      j = JSON.parse(lines[i]);
    } catch {
      continue; // the first line of the tail may be cut
    }
    const p = j?.payload ?? j?.msg ?? j;
    const w = p?.type === 'token_count' ? codexWindows(p.rate_limits) : [];
    if (w.length) return w;
  }
  return [];
}

/** What Codex last said about the plan's usage, for this thread. */
export function codexUsage(threadId: string | undefined, home?: string, now?: number): UsageWindow[] {
  const f = threadId ? findRollout(threadId, home, now) : null;
  return f ? lastRateLimits(f) : [];
}
