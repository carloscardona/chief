// How a goal reads, shared by the server (Chief's view, its briefs) and the app (the Goals page).
import type { Agent, Goal, Outcome } from './types.ts';
import { fmtRate, fmtTokens, gradeOf } from './grades.ts';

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

// ---------------------------------------------------------------- what a goal has cost

export interface GoalTotals {
  /** Jobs that finished at least one turn. */
  jobs: number;
  /** Time the jobs spent working, all turns, in minutes (to a tenth). */
  minutes: number;
  /** Tokens, every provider (jobs from before 0.1.22 kept none). */
  tokens: number;
  /** Money on paid models (OpenRouter). */
  usd: number;
  /** Graded good or bad; jobs finished less than a day ago, or stopped, aren't. */
  graded: number;
  good: number;
  /** good ÷ graded, 0–1; undefined with nothing graded. */
  rate?: number;
}

/** Everything the goal's jobs have used since it started, from the track record, which keeps each
 *  job after it's cleared from the list. A job counts when its record names the goal, or (for jobs
 *  recorded before records named goals) when the goal's week or the job itself does. */
export function goalTotals(g: Goal, outcomes: Outcome[] | undefined, agents: Agent[] = [], now = Date.now()): GoalTotals {
  const ids = new Set([...(g.week?.agentIds ?? []), ...agents.filter((a) => a.goalId === g.id).map((a) => a.id)]);
  const mine = (outcomes ?? []).filter((o) => o && (o.goalId ? o.goalId === g.id : ids.has(o.agentId)));
  const t: GoalTotals = { jobs: mine.length, minutes: 0, tokens: 0, usd: 0, graded: 0, good: 0 };
  for (const o of mine) {
    t.minutes += o.minutes || 0;
    t.tokens += (o.tokensIn || 0) + (o.tokensOut || 0);
    t.usd += o.usd || 0;
    const grade = gradeOf(o, now).grade;
    if (grade === 'good' || grade === 'bad') t.graded++;
    if (grade === 'good') t.good++;
  }
  t.minutes = Math.round(t.minutes * 10) / 10;
  t.usd = Math.round(t.usd * 1e4) / 1e4;
  if (t.graded) t.rate = t.good / t.graded;
  return t;
}

/** "under a minute", "1 minute", "25 minutes", "2.5 hours". Short jobs are common, so a goal's
 *  time is added up in minutes and only shown in hours from an hour up. */
export function workTime(minutes: number): string {
  if (minutes < 0.5) return 'under a minute';
  if (minutes < 59.5) {
    const m = Math.round(minutes);
    return m === 1 ? '1 minute' : `${m} minutes`;
  }
  const h = Math.round(minutes / 6) / 10;
  return h === 1 ? '1 hour' : `${h} hours`;
}

/** "6 jobs so far: 2.5 hours of work, 340k tokens, $0.42 on paid models, 4 of 5 graded good (80%)". */
export function totalsText(t: GoalTotals): string {
  if (!t.jobs) return 'No jobs finished yet';
  const parts = [`${workTime(t.minutes)} of work`];
  if (t.tokens) parts.push(`${fmtTokens(t.tokens)} tokens`);
  if (t.usd) parts.push(`$${t.usd < 0.01 ? t.usd.toFixed(4) : t.usd.toFixed(2)} on paid models`);
  parts.push(t.graded ? `${t.good} of ${t.graded} graded good (${fmtRate(t.rate)})` : 'none graded yet');
  return `${t.jobs} ${t.jobs === 1 ? 'job' : 'jobs'} so far: ${parts.join(', ')}`;
}
