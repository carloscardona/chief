// Every job gets a grade. The user's verdict counts first, then Chief's; without either, the grade
// comes from what happened to the job: it failed, it was sent back with a follow-up, or another job
// redid it on the same task. A job left alone for a day after it finished is good. A job someone
// stopped isn't graded unless one of those happened too: stopping it may just mean a change of mind.
// Shared so the server (Chief's snapshot, check-ins) and the app (the track record) agree.
import type { Outcome } from './types.ts';

/** How long a finished job waits without being sent back or redone before it counts as good. */
export const SETTLE_MS = 24 * 3_600_000;

/** pending: finished less than a day ago. none: stopped, so not counted either way. */
export type Grade = 'good' | 'bad' | 'pending' | 'none';
export type GradedBy = 'user' | 'chief' | 'signals';

/** Why a job was graded bad by what happened to it, in a few words; '' if it wasn't. */
export function badSignal(o: Outcome): string {
  if (o.status === 'failed') return 'it failed';
  if (o.redoneBy) return 'another job redid it';
  if (o.sentBack) return `it was sent back${o.sentBack > 1 ? ` ${o.sentBack} times` : ''}`;
  return '';
}

export function gradeOf(o: Outcome, now = Date.now()): { grade: Grade; by: GradedBy } {
  if (o.verdict && o.by === 'user') return { grade: o.verdict, by: 'user' };
  if (o.verdict) return { grade: o.verdict, by: 'chief' };
  if (badSignal(o)) return { grade: 'bad', by: 'signals' };
  if (o.status === 'stopped') return { grade: 'none', by: 'signals' };
  return { grade: now - (o.updatedAt || o.at) >= SETTLE_MS ? 'good' : 'pending', by: 'signals' };
}

// ---------------------------------------------------------------- the report card

export interface MonthStats {
  jobs: number;
  /** Graded good or bad (not the ones still waiting). */
  graded: number;
  good: number;
  /** good ÷ graded, 0–1; undefined with nothing graded. */
  rate?: number;
  /** Average per job: money (OpenRouter), tokens (jobs that kept them; none before 0.1.22), minutes. */
  usd: number;
  tokens?: number;
  minutes: number;
}
export interface CardRow {
  kind: string;
  now: MonthStats;
  before: MonthStats;
}

/** The first moment of the month `t` falls in, `back` months earlier (negative: later). */
export const monthStart = (t: number, back = 0) => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth() - back, 1).getTime();
};
export const monthName = (t: number) => new Date(t).toLocaleDateString('en-US', { month: 'long' });

function stats(list: Outcome[], now: number): MonthStats {
  const grades = list.map((o) => gradeOf(o, now).grade);
  const graded = grades.filter((g) => g === 'good' || g === 'bad').length;
  const good = grades.filter((g) => g === 'good').length;
  const withTokens = list.filter((o) => o.tokensIn != null || o.tokensOut != null);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
  return {
    jobs: list.length,
    graded,
    good,
    rate: graded ? good / graded : undefined,
    usd: Math.round(avg(list.map((o) => o.usd || 0)) * 1e4) / 1e4,
    tokens: withTokens.length ? Math.round(avg(withTokens.map((o) => (o.tokensIn ?? 0) + (o.tokensOut ?? 0)))) : undefined,
    minutes: Math.round(avg(list.map((o) => o.minutes || 0)) * 10) / 10,
  };
}

const KINDS = ['research', 'coding', 'writing', 'data', 'lookup', 'other'];

/** Per kind of job, the month `at` falls in against the month before: what the roadmap's Stage 3
 *  waits for (success rate and cost per job, better month over month). Kinds with no jobs in either
 *  month are left out. A job counts in the month it started. */
export function reportCard(outcomes: Outcome[] | undefined, at = Date.now(), now = Date.now()): CardRow[] {
  const thisStart = monthStart(at);
  const lastStart = monthStart(at, 1);
  const nextStart = monthStart(at, -1);
  const rows: CardRow[] = [];
  for (const kind of KINDS) {
    const of = (from: number, to: number) => (outcomes ?? []).filter((o) => o?.kind === kind && o.at >= from && o.at < to);
    const cur = of(thisStart, nextStart);
    const prev = of(lastStart, thisStart);
    if (cur.length || prev.length) rows.push({ kind, now: stats(cur, now), before: stats(prev, now) });
  }
  return rows;
}

export const fmtRate = (r?: number) => (r == null ? '–' : `${Math.round(r * 100)}%`);
export const fmtTokens = (n?: number) => (n == null ? '–' : n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** One line per kind, earlier month first: "research: 82% → 88% good (40 → 52 jobs), 41k → 33k tokens a job". */
export function reportCardLines(rows: CardRow[]): string[] {
  return rows.map((r) => {
    const parts = [`${fmtRate(r.before.rate)} → ${fmtRate(r.now.rate)} good (${r.before.jobs} → ${r.now.jobs} jobs)`];
    if (r.before.tokens != null || r.now.tokens != null) parts.push(`${fmtTokens(r.before.tokens)} → ${fmtTokens(r.now.tokens)} tokens a job`);
    if (r.before.usd || r.now.usd) parts.push(`$${r.before.usd.toFixed(3)} → $${r.now.usd.toFixed(3)} a job on paid models`);
    return `${r.kind}: ${parts.join(', ')}`;
  });
}
