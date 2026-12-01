// How a goal reads, shared by the server (Chief's view, its briefs) and the app (the Goals page).
import type { Goal } from './types.ts';

const DAY = 86_400_000;

export const fmtValue = (v: number, unit?: string) => `${Number.isInteger(v) ? v : v.toFixed(2)}${unit ? ` ${unit}` : ''}`;
export const targetText = (g: Goal) => `${g.target.op === 'at_least' ? 'at least' : 'at most'} ${fmtValue(g.target.value, g.measure.unit)}`;
export const isMet = (g: Goal, v = g.readings.at(-1)?.value) => v != null && (g.target.op === 'at_least' ? v >= g.target.value : v <= g.target.value);
export const kindOf = (g: Goal) => g.kind ?? 'reach';

/** The Monday of the week `t` falls in, as a local date. */
export function weekOf(t: number): string {
  const d = new Date(t);
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.toLocaleDateString('en-CA');
}

/** When the current week or month began and ends, for a number that restarts. */
export function period(g: Goal, now = Date.now()): { start: number; end: number; name: string } | undefined {
  if (!g.resets) return undefined;
  if (g.resets === 'week') {
    const start = new Date(`${weekOf(now)}T00:00`).getTime();
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    return { start, end: end.getTime(), name: 'week' };
  }
  const d = new Date(now);
  return { start: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), end: new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime(), name: 'month' };
}

/** For a number that restarts: where it stands against where it should be by now. */
export function pace(g: Goal, now = Date.now()) {
  const p = period(g, now);
  if (!p) return undefined;
  const fraction = Math.min(1, Math.max(0, (now - p.start) / (p.end - p.start)));
  const last = g.readings.at(-1);
  const value = last && last.at >= p.start ? last.value : undefined;
  const expected = g.target.value * fraction;
  const behind = value != null && (g.target.op === 'at_least' ? value < expected : value > expected);
  return { ...p, fraction, value, expected, behind };
}

/** How the measure is moving, in a few words: its pace through the period for a number that
 *  restarts, else how it moved over the last week. */
export function trendText(g: Goal, now = Date.now()): string {
  const pc = pace(g, now);
  if (pc) {
    if (pc.value == null) return `no reading this ${pc.name} yet`;
    const through = `${Math.round(pc.fraction * 100)}% through the ${pc.name}`;
    if (isMet(g)) return `${through}, target ${g.target.op === 'at_least' ? 'reached' : 'kept'} so far`;
    return `${through}, ${pc.behind ? 'behind' : 'on'} pace (about ${fmtValue(Math.round(pc.expected * 10) / 10, g.measure.unit)} expected by now)`;
  }
  const last = g.readings.at(-1);
  if (!last) return 'no readings yet';
  const before = [...g.readings].reverse().find((r) => r.at <= now - 6 * DAY) ?? g.readings[0];
  if (before === last || before.value === last.value) return 'no change this week';
  const d = last.value - before.value;
  const better = g.target.op === 'at_least' ? d > 0 : d < 0;
  return `${d > 0 ? 'up' : 'down'} ${fmtValue(Math.abs(d), g.measure.unit)} this week (${better ? 'toward' : 'away from'} the target)`;
}

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
