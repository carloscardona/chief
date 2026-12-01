// Run with: npx tsx server/grades.test.ts
// Every job gets a grade (shared/grades.ts): the user's verdict, else Chief's, else what happened to
// it. Sent back with a follow-up, redone by a later job of the same kind on the same task, failed or
// stopped is bad; left alone for a day is good. The track record counts the grades.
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
t('a stopped job is bad', g(mk({ status: 'stopped' })).grade === 'bad');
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

fs.rmSync(process.env.CHIEF_HOME!, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
