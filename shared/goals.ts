// How a goal reads, shared by the server (Chief's view, its briefs) and the app (the Goals page).
import type { Goal } from './types.ts';

const DAY = 86_400_000;

export const fmtValue = (v: number, unit?: string) => `${Number.isInteger(v) ? v : v.toFixed(2)}${unit ? ` ${unit}` : ''}`;
export const targetText = (g: Goal) => `${g.target.op === 'at_least' ? 'at least' : 'at most'} ${fmtValue(g.target.value, g.measure.unit)}`;
export const isMet = (g: Goal, v = g.readings.at(-1)?.value) => v != null && (g.target.op === 'at_least' ? v >= g.target.value : v <= g.target.value);

/** How the measure moved over the last week, in a few words. */
export function trendText(g: Goal, now = Date.now()): string {
  const last = g.readings.at(-1);
  if (!last) return 'no readings yet';
  const before = [...g.readings].reverse().find((r) => r.at <= now - 6 * DAY) ?? g.readings[0];
  if (before === last || before.value === last.value) return 'no change this week';
  const d = last.value - before.value;
  const better = g.target.op === 'at_least' ? d > 0 : d < 0;
  return `${d > 0 ? 'up' : 'down'} ${fmtValue(Math.abs(d), g.measure.unit)} this week (${better ? 'toward' : 'away from'} the target)`;
}

/** The Monday of the week `t` falls in, as a local date. */
export function weekOf(t: number): string {
  const d = new Date(t);
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.toLocaleDateString('en-CA');
}

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
