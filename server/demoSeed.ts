// The demo's past jobs. On a fresh demo the track record would stay almost empty for a day (a job is
// only graded a day after it finishes), so the demo starts with a few dozen made-up jobs over the last
// two months: the report card then shows last month against this one, some kinds better, some worse.
// Only ever with CHIEF_MOCK=1, never in the real ~/.chief, and only while the track record is empty.
import os from 'node:os';
import path from 'node:path';
import type { JobKind, Outcome } from '../shared/types.ts';
import { SETTLE_MS, monthStart } from '../shared/grades.ts';
import { HOME, MOCK, changed, state } from './store.ts';

/** Per kind: jobs and how many turned out good, last month then this month. */
const PLAN: { kind: JobKind; agent: string; before: [number, number]; now: [number, number]; tokens: number }[] = [
  { kind: 'research', agent: 'Researcher', before: [8, 5], now: [7, 6], tokens: 42_000 },
  { kind: 'coding', agent: 'Builder', before: [7, 6], now: [6, 4], tokens: 88_000 },
  { kind: 'writing', agent: 'Writer', before: [5, 3], now: [5, 4], tokens: 26_000 },
  { kind: 'data', agent: 'Analyst', before: [4, 3], now: [3, 3], tokens: 31_000 },
  { kind: 'lookup', agent: 'Lookup', before: [3, 3], now: [3, 2], tokens: 9_000 },
];

/** The ways a job turns out bad, taken in turn. */
const BAD: Partial<Outcome>[] = [{ sentBack: 1 }, { status: 'failed' }, { verdict: 'bad', by: 'user', reason: 'Missed the point of the brief' }, { sentBack: 2 }];

/** The made-up jobs, for a demo opened at `now`. Same every time, so the demo looks the same. */
export function demoOutcomes(now = Date.now()): Outcome[] {
  const thisStart = monthStart(now);
  const lastStart = monthStart(now, 1);
  // This month's jobs finished more than a day ago, so they're graded; early in a month, as much
  // of it as there is.
  const thisEnd = Math.max(thisStart + 1, now - SETTLE_MS - 3_600_000);
  const out: Outcome[] = [];
  let n = 0;
  let bad = 0;
  for (const p of PLAN)
    for (const [from, to, [jobs, good]] of [
      [lastStart, thisStart, p.before],
      [thisStart, thisEnd, p.now],
    ] as const)
      for (let i = 0; i < jobs; i++) {
        const at = Math.round(from + ((i + 0.5) / jobs) * (to - from));
        const minutes = Math.round((4 + ((n * 7) % 19)) * 10) / 10;
        const tokens = Math.round(p.tokens * (0.7 + ((n * 13) % 7) / 10));
        const o: Outcome = {
          agentId: `demo_${++n}`,
          agent: p.agent,
          kind: p.kind,
          provider: 'mock',
          model: p.kind === 'coding' ? 'strong' : 'balanced',
          status: 'done',
          turns: 1,
          steps: 8 + (n % 12),
          minutes,
          usd: 0,
          tokensIn: Math.round(tokens * 0.93),
          tokensOut: Math.round(tokens * 0.07),
          at,
          updatedAt: Math.min(at + minutes * 60_000, now - SETTLE_MS),
        };
        // The first `good` of each month are left alone (good after a day); the rest went wrong.
        if (i >= good) Object.assign(o, BAD[bad++ % BAD.length]);
        out.push(o);
      }
  return out;
}

/** Fill the demo's empty track record. Returns how many jobs were added (0: not a fresh demo). */
export function seedDemo(home = HOME, now = Date.now()): number {
  if (!MOCK || path.resolve(home) === path.join(os.homedir(), '.chief')) return 0;
  if (state.outcomes.length) return 0;
  state.outcomes = demoOutcomes(now);
  changed();
  return state.outcomes.length;
}
