// Run with: npx tsx server/grades.test.ts
// Every job gets a grade (shared/grades.ts): the user's verdict, else Chief's, else what happened to
// it. Sent back with a follow-up, redone by a later job of the same kind on the same task, failed or
// is bad; left alone for a day is good; stopped isn't counted. The track record counts the grades.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-grades-test-'));
process.env.CHIEF_MOCK = '1';
let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${JSON.stringify(got)}`);
};

const { state } = await import('./store.ts');
const { gradeOf, badSignal, SETTLE_MS } = await import('../shared/grades.ts');
const { scorecard } = await import('../shared/scorecard.ts');
const { recordOutcome, noteRedo, rateAgent } = await import('./outcomes.ts');
const { messageAgent } = await import('./agents.ts');
type O = (typeof state.outcomes)[number];

const now = Date.now();
const mk = (extra: Partial<O> = {}): O => ({
  agentId: 'a',
  agent: 'x',
  kind: 'research',
  provider: 'claude',
  model: 'm',
  status: 'done',
  turns: 1,
  steps: 1,
  minutes: 1,
  usd: 0,
  at: now - SETTLE_MS,
  updatedAt: now - SETTLE_MS,
  ...extra,
});
const g = (o: O) => gradeOf(o, now);

// ---- the rules
t('a job left alone for a day after it finished is good', g(mk()).grade === 'good' && g(mk()).by === 'signals');
t('…before that it isn’t graded yet', g(mk({ updatedAt: now - 3_600_000 })).grade === 'pending');
t('a failed job is bad', g(mk({ status: 'failed' })).grade === 'bad' && badSignal(mk({ status: 'failed' })) === 'it failed');
t('a stopped job isn’t counted either way', g(mk({ status: 'stopped' })).grade === 'none' && badSignal(mk({ status: 'stopped' })) === '');
t('…unless it was also sent back or redone', g(mk({ status: 'stopped', redoneBy: 'b' })).grade === 'bad');
t(
  'the track record and report card leave stopped jobs out of good and bad',
  (() => {
    const r = scorecard([mk({ agentId: 'st', status: 'stopped' })], now)[0];
    return r.good === 0 && r.bad === 0 && r.pending === 0;
  })(),
);
t('a job sent back is bad, at once', g(mk({ sentBack: 2, updatedAt: now })).grade === 'bad' && badSignal(mk({ sentBack: 2 })) === 'it was sent back 2 times');
t('a job another one redid is bad', g(mk({ redoneBy: 'b' })).grade === 'bad');
t('Chief’s verdict counts over what happened', g(mk({ sentBack: 1, verdict: 'good', by: 'chief' })).grade === 'good' && g(mk({ verdict: 'bad', by: 'chief' })).by === 'chief');
t('the user’s verdict counts over everything', g(mk({ status: 'failed', verdict: 'good', by: 'user' })).grade === 'good' && g(mk({ verdict: 'bad', by: 'user' })).by === 'user');

// ---- the signals, recorded as they happen
const worker = (id: string, extra: object = {}) => {
  const a: any = {
    id,
    role: 'worker',
    name: id,
    provider: 'mock',
    status: 'done',
    activity: '',
    result: 'r',
    error: '',
    todos: [],
    subagents: [],
    cwd: process.env.CHIEF_HOME,
    prompt: 'p',
    costUsd: 0,
    tokensIn: 1200,
    tokensOut: 300,
    toolCalls: 4,
    turns: 1,
    createdAt: now,
    updatedAt: now,
    kind: 'research',
    taskId: 'tk1',
    ...extra,
  };
  state.agents.push(a);
  return a;
};
const w1 = worker('w1');
recordOutcome(w1, 'done', 2, 'm');
const o1 = state.outcomes.find((o) => o.agentId === 'w1')!;
t('an outcome keeps its tokens and task', o1.tokensIn === 1200 && o1.tokensOut === 300 && o1.taskId === 'tk1');
messageAgent('w1', 'The prices are wrong, check them again', 'manager');
t('a follow-up to a finished job marks it sent back', o1.sentBack === 1 && gradeOf(o1).grade === 'bad');
const w2 = worker('w2', { status: 'running' });
recordOutcome({ ...w2, status: 'running' }, 'stopped', 1, 'm');
const o2 = state.outcomes.find((o) => o.agentId === 'w2')!;
messageAgent('w2', 'carry on', 'manager');
t('a follow-up to a job that hadn’t finished isn’t a send-back', !o2.sentBack);

const w3 = worker('w3', { taskId: 'tk2' });
recordOutcome(w3, 'done', 1, 'm');
const w4 = worker('w4', { taskId: 'tk2', kind: 'coding' });
noteRedo(w4);
const o3 = state.outcomes.find((o) => o.agentId === 'w3')!;
t('a different kind of job on the same task isn’t a redo (research, then coding)', !o3.redoneBy);
noteRedo(worker('w5', { taskId: 'tk3' }));
t('a job that only shares a name, on another task, isn’t a redo', !o3.redoneBy);
noteRedo(worker('w6', { taskId: 'tk2' }));
t('a new job of the same kind on the same task redoes it', o3.redoneBy === 'w6' && gradeOf(o3).grade === 'bad');
rateAgent('w3', 'good', 'user');
t('…unless the user says it was good', gradeOf(o3).grade === 'good');

// ---- the track record counts grades
const rows = scorecard([mk({ agentId: 'p' }), mk({ agentId: 'q', sentBack: 1 }), mk({ agentId: 'r', updatedAt: now }), mk({ agentId: 's', verdict: 'good', by: 'user' })], now);
t('the track record counts every job’s grade, and the ones not graded yet', rows[0].good === 2 && rows[0].bad === 1 && rows[0].pending === 1 && rows[0].rated === 1, rows[0]);

// ---- the report card: this month against last, per kind of job
const { reportCard, reportCardLines, monthStart } = await import('../shared/grades.ts');
const at = new Date(2026, 11, 15, 12).getTime(); // mid-December
const dec = (d: number) => new Date(2026, 11, d, 9).getTime();
const nov = (d: number) => new Date(2026, 10, d, 9).getTime();
const job = (when: number, extra: Partial<O> = {}) => mk({ at: when, updatedAt: when, tokensIn: 30_000, tokensOut: 10_000, ...extra });
const card = reportCard(
  [
    job(nov(3), { status: 'failed' }),
    job(nov(10)),
    job(new Date(2026, 10, 30, 23).getTime()), // late on the last day of November
    job(dec(1), { tokensIn: 20_000, tokensOut: 5_000 }),
    job(dec(2), { tokensIn: 20_000, tokensOut: 5_000 }),
    job(dec(15), { updatedAt: at - 3_600_000 }), // finished an hour ago: not graded yet
    job(new Date(2026, 9, 20).getTime()), // October: neither month
    job(dec(5), { kind: 'coding', usd: 0.02, provider: 'openrouter', tokensIn: undefined, tokensOut: undefined }),
  ],
  at,
  at,
);
const research = card.find((r) => r.kind === 'research')!;
t('jobs land in the month they started', research.before.jobs === 3 && research.now.jobs === 3, research);
t('the success rate is good out of graded, leaving out ones not graded yet', Math.round(research.before.rate! * 100) === 67 && research.now.rate === 1 && research.now.graded === 2);
t('tokens per job, averaged', research.before.tokens === 40_000 && research.now.tokens === Math.round((25_000 * 2 + 40_000) / 3));
const coding = card.find((r) => r.kind === 'coding')!;
t(
  'a month with no jobs has no rate, and old outcomes without tokens show none',
  coding.before.jobs === 0 && coding.before.rate === undefined && coding.now.tokens === undefined && coding.now.usd === 0.02,
);
t('kinds with no jobs in either month are left out', !card.some((r) => r.kind === 'writing'));
const lines = reportCardLines(card);
t(
  'Chief’s lines read earlier month first',
  lines[0] === 'research: 67% → 100% good (3 → 3 jobs), 40k → 30k tokens a job' && /coding: – → 100% good \(0 → 1 jobs\), \$0\.000 → \$0\.020 a job on paid models/.test(lines[1]),
  lines,
);
t('months begin on the 1st, at midnight', monthStart(at) === new Date(2026, 11, 1).getTime() && monthStart(at, 1) === new Date(2026, 10, 1).getTime());

// ---- the first check-in of a month brings last month's report card
const { review } = await import('./checkins.ts');
state.outcomes = [mk({ at: monthStart(now, 1) + 86_400_000, updatedAt: monthStart(now, 1) + 86_400_000, tokensIn: 1000, tokensOut: 0 })];
state.checkins = [{ at: monthStart(now) - 3_600_000 } as any];
const section = () => review(now).find((s) => s.section.startsWith('Report card'));
t('the first check-in of a month has last month’s report card', !!section() && /research: – → 100% good \(0 → 1 jobs\)/.test(section()!.items[0]), section());
state.checkins = [{ at: monthStart(now) + 60_000 } as any];
t('…later ones that month don’t', !section());

// ---- the check-in hands Chief the jobs graded bad that nobody rated
state.checkins = [{ at: now - 3_600_000 } as any];
worker('w9', { playbook: 'price-check' });
state.outcomes = [
  mk({ agentId: 'w9', agent: 'Price check', sentBack: 1, updatedAt: now - 60_000 }),
  mk({ agentId: 'x2', agent: 'Old one', sentBack: 1, updatedAt: now - 3 * 86_400_000 }),
  mk({ agentId: 'x3', agent: 'Broke', status: 'failed', updatedAt: now - 60_000 }),
  mk({ agentId: 'x4', agent: 'Fine', updatedAt: now - 60_000 }),
];
const bad = () => review(now).find((s) => s.section.startsWith('Jobs graded bad'))?.items ?? [];
t(
  'the check-in lists a job sent back since the last one, with the playbook it followed',
  bad().length === 1 && /agent w9 "Price check" .*it was sent back; it followed the playbook "price-check"/.test(bad()[0]),
  bad(),
);
t(
  '…and asks Chief to rate it and fix the playbook',
  review(now).some((s) => /rate_agent.*update_playbook/.test(s.section)),
);
rateAgent('w9', 'good', 'chief', 'the follow-up was new work, not a fix');
t('once Chief rates it, it’s off the list', bad().length === 0);

fs.rmSync(process.env.CHIEF_HOME!, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
