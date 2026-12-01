// Every job gets a grade. The user's verdict counts first, then Chief's; without either, the grade
// comes from what happened to the job: it failed or was stopped, it was sent back with a follow-up,
// or another job redid it on the same task. A job left alone for a day after it finished is good.
// Shared so the server (Chief's snapshot, check-ins) and the app (the track record) agree.
import type { Outcome } from './types.ts';

/** How long a finished job waits without being sent back or redone before it counts as good. */
export const SETTLE_MS = 24 * 3_600_000;

export type Grade = 'good' | 'bad' | 'pending';
export type GradedBy = 'user' | 'chief' | 'signals';

/** Why a job was graded bad by what happened to it, in a few words; '' if it wasn't. */
export function badSignal(o: Outcome): string {
  if (o.status === 'failed') return 'it failed';
  if (o.status === 'stopped') return 'it was stopped';
  if (o.redoneBy) return 'another job redid it';
  if (o.sentBack) return `it was sent back${o.sentBack > 1 ? ` ${o.sentBack} times` : ''}`;
  return '';
}

export function gradeOf(o: Outcome, now = Date.now()): { grade: Grade; by: GradedBy } {
  if (o.verdict && o.by === 'user') return { grade: o.verdict, by: 'user' };
  if (o.verdict) return { grade: o.verdict, by: 'chief' };
  if (badSignal(o)) return { grade: 'bad', by: 'signals' };
  return { grade: now - (o.updatedAt || o.at) >= SETTLE_MS ? 'good' : 'pending', by: 'signals' };
}
