// The track record: how each model did on each kind of job, from the outcomes Chief keeps (one per
// worker) and the verdicts the user or Chief gave. Chief sees it in its snapshot when it picks a
// model for a new worker; the user sees it on the Track record page. Every job counts with its grade
// (shared/grades.ts): a verdict if someone gave one, else what happened to the job.
import type { JobKind, Outcome } from './types.ts';
import { gradeOf } from './grades.ts';
import { fmtUsd } from './spending.ts';

export const WINDOW_DAYS = 90;
/** Only the newest runs of each model on each kind of job count, so old results fade out. */
export const PER_GROUP = 30;

export interface ScoreRow {
  kind: JobKind;
  provider: string;
  model: string;
  runs: number;
  /** Graded good or bad: by a verdict, or by what happened to the job. Failed jobs are bad. */
  good: number;
  bad: number;
  failed: number;
  /** Finished less than a day ago with no verdict: not graded yet. */
  pending: number;
  /** Rated by the user or Chief, rather than graded by what happened. */
  rated: number;
  avgSteps: number;
  avgMinutes: number;
  usd: number;
  lastAt: number;
}

/** Who decided: the user's verdict always wins over Chief's. Kept here so both sides agree. */
export function applyVerdict(o: Outcome, verdict: 'good' | 'bad' | null, by: 'user' | 'chief', reason?: string): boolean {
  if (by === 'chief' && o.by === 'user' && o.verdict) return false;
  if (!verdict) {
    delete o.verdict;
    delete o.by;
    delete o.reason;
  } else {
    o.verdict = verdict;
    o.by = by;
    const r = String(reason ?? '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 200);
    if (r) o.reason = r;
    else delete o.reason;
  }
  return true;
}

/** Score for ordering, best first: share of good runs, minus bad ones. */
const score = (r: ScoreRow) => (r.good - r.bad) / Math.max(1, r.runs);

/** Rows per kind of job and model, best first within each kind. Runs that only landed on a model
 *  because the chosen provider was out (fellBack) don't count. */
export function scorecard(outcomes: Outcome[] | undefined, now = Date.now()): ScoreRow[] {
  const since = now - WINDOW_DAYS * 86_400_000;
  const groups = new Map<string, Outcome[]>();
  for (const o of outcomes ?? []) {
    if (!o || o.fellBack || (o.updatedAt || o.at) < since) continue;
    const key = `${o.kind}\u0000${o.provider}\u0000${o.model}`;
    const g = groups.get(key);
    if (g) g.push(o);
    else groups.set(key, [o]);
  }
  const rows: ScoreRow[] = [];
  for (const g of groups.values()) {
    const recent = g.sort((a, b) => (b.updatedAt || b.at) - (a.updatedAt || a.at)).slice(0, PER_GROUP);
    const n = recent.length;
    const sum = (f: (o: Outcome) => number) => recent.reduce((s, o) => s + (f(o) || 0), 0);
    const grades = recent.map((o) => gradeOf(o, now));
    rows.push({
      kind: recent[0].kind,
      provider: recent[0].provider,
      model: recent[0].model,
      runs: n,
      good: grades.filter((g) => g.grade === 'good').length,
      bad: grades.filter((g) => g.grade === 'bad').length,
      failed: recent.filter((o) => o.status === 'failed' && o.verdict !== 'good').length,
      pending: grades.filter((g) => g.grade === 'pending').length,
      rated: grades.filter((g) => g.by !== 'signals').length,
      avgSteps: Math.round(sum((o) => o.steps) / n),
      avgMinutes: Math.round((sum((o) => o.minutes) / n) * 10) / 10,
      usd: Math.round(sum((o) => o.usd) * 1e4) / 1e4,
      lastAt: recent[0].updatedAt || recent[0].at,
    });
  }
  const order = (k: string) => ['research', 'coding', 'writing', 'data', 'lookup', 'other'].indexOf(k);
  return rows.sort((a, b) => order(a.kind) - order(b.kind) || score(b) - score(a) || b.runs - a.runs || b.lastAt - a.lastAt);
}

/** The line Chief reads: per kind of job, each model's record, best first. A model shows once it
 *  has two runs of that kind, or one that someone rated. Capped so the snapshot stays small. Bad
 *  includes failed ones, and jobs sent back or redone. */
export function trackRecordLine(rows: ScoreRow[], maxChars = 1800): string {
  const shown = rows.filter((r) => r.runs >= 2 || r.rated > 0);
  if (!shown.length) return '';
  const byKind = new Map<string, string[]>();
  for (const r of shown) {
    const parts = [`${r.runs} run${r.runs === 1 ? '' : 's'}`, `${r.good} good`, `${r.bad} bad`];
    if (r.failed) parts.push(`${r.failed} failed`);
    if (r.pending) parts.push(`${r.pending} not graded yet`);
    parts.push(`~${r.avgSteps} steps`, `~${r.avgMinutes} min`);
    if (r.usd > 0) parts.push(`${fmtUsd(r.usd)} total`);
    const list = byKind.get(r.kind) ?? [];
    list.push(`${r.provider}:${r.model} (${parts.join(', ')})`);
    byKind.set(r.kind, list);
  }
  let line = `track record, last ${WINDOW_DAYS} days (good/bad: the user's verdict, else yours, else what happened: failed, sent back or redone is bad; left alone for a day is good; stopped isn't counted):`;
  for (const [kind, list] of byKind) {
    let seg = ` ${kind}: `;
    let added = 0;
    for (const item of list) {
      const next = `${added ? '; ' : ''}${item}`;
      if (line.length + seg.length + next.length > maxChars) break;
      seg += next;
      added++;
    }
    if (!added) break;
    if (added < list.length) seg += `; +${list.length - added} more`;
    line += `${seg}.`;
  }
  return line;
}
