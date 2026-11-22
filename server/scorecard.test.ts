// Run with: npx tsx server/scorecard.test.ts
// The track record: outcomes per worker, verdicts (the user's beat Chief's), the per-model summary
// and the line Chief reads, and an older install's agents becoming outcomes on upgrade.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-scorecard-test-'));
process.env.CHIEF_HOME = home;

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const now = Date.now();
const day = 86_400_000;
// A 0.1.3 state: finished workers, a quick job, Chief itself and a running worker; no outcomes yet.
const agent = (id: string, extra: object) => ({
  id,
  role: 'worker',
  name: id,
  provider: 'claude',
  status: 'done',
  costUsd: 0,
  tokensIn: 0,
  tokensOut: 0,
  toolCalls: 7,
  turns: 1,
  createdAt: now - 3600e3,
  updatedAt: now,
  startedAt: now - 600e3,
  endedAt: now,
  ...extra,
});
fs.writeFileSync(
  path.join(home, 'state.json'),
  JSON.stringify({
    settings: {},
    agents: [
      { ...agent('pm', {}), role: 'pm', name: 'Chief' },
      agent('w1', { model: 'claude-sonnet' }),
      agent('w2', { provider: 'openrouter', activeModel: 'x/cheap', costUsd: 0.012, status: 'failed' }),
      agent('w3', { quick: { json: false, inputs: [] }, provider: 'local' }),
      agent('w4', { status: 'running' }),
    ],
  }),
);

const { state } = await import('./store.ts');
const { scorecard, trackRecordLine, applyVerdict, PER_GROUP } = await import('../shared/scorecard.ts');
type O = (typeof state.outcomes)[number];

t(
  'finished workers from before become outcomes (not Chief, quick jobs or running ones)',
  state.outcomes.map((o) => o.agentId).join() === 'w1,w2',
  state.outcomes.map((o) => o.agentId),
);
const w2 = state.outcomes.find((o) => o.agentId === 'w2')!;
t(
  'they keep model, status, steps, minutes and OpenRouter cost; kind unknown',
  w2.model === 'x/cheap' && w2.status === 'failed' && w2.steps === 7 && w2.minutes === 10 && w2.usd === 0.012 && w2.kind === 'other',
  w2,
);

// Verdicts.
const o: O = { ...w2 };
applyVerdict(o, 'good', 'chief', '  complete,\n checked  ');
t('Chief can rate; the reason is tidied', o.verdict === 'good' && o.by === 'chief' && o.reason === 'complete, checked', o);
applyVerdict(o, 'bad', 'user', 'wrong prices');
t('the user’s verdict replaces Chief’s', o.verdict === 'bad' && o.by === 'user' && o.reason === 'wrong prices');
t('and Chief can’t overwrite it', applyVerdict(o, 'good', 'chief', 'looks fine') === false && o.verdict === 'bad' && o.by === 'user');
applyVerdict(o, null, 'user');
t('the user can clear it', !o.verdict && !o.by && !o.reason);
t('then Chief can rate again', applyVerdict(o, 'good', 'chief') && o.verdict === 'good' && !o.reason);

// The summary.
let n = 0;
const mk = (kind: O['kind'], provider: O['provider'], model: string, extra: Partial<O> = {}): O => ({
  agentId: `a${++n}`,
  agent: 'x',
  kind,
  provider,
  model,
  status: 'done',
  turns: 1,
  steps: 10,
  minutes: 2,
  usd: 0,
  at: now - day,
  updatedAt: now - day,
  ...extra,
});
const list: O[] = [
  mk('research', 'claude', 'sonnet', { verdict: 'good', by: 'user' }),
  mk('research', 'claude', 'sonnet', { verdict: 'good', by: 'chief', steps: 20 }),
  mk('research', 'openrouter', 'cheap', { verdict: 'bad', by: 'user', usd: 0.02 }),
  mk('research', 'openrouter', 'cheap', { status: 'failed', usd: 0.01 }),
  mk('research', 'codex', 'gpt', { fellBack: true, verdict: 'bad', by: 'user' }),
  mk('research', 'local', 'qwen', { status: 'limit' }),
  mk('coding', 'codex', 'gpt', { verdict: 'good', by: 'user', minutes: 5 }),
  mk('coding', 'claude', 'sonnet', { updatedAt: now - 100 * day, at: now - 100 * day, verdict: 'bad', by: 'user' }),
];
const rows = scorecard(list, now);
const row = (k: string, m: string) => rows.find((r) => r.kind === k && r.model === m);
t(
  'grouped by kind and model',
  rows.length === 3,
  rows.map((r) => `${r.kind}:${r.model}`),
);
t('counts good, bad and failed', row('research', 'sonnet')?.good === 2 && row('research', 'cheap')?.bad === 1 && row('research', 'cheap')?.failed === 1);
t('averages steps and adds up cost', row('research', 'sonnet')?.avgSteps === 15 && row('research', 'cheap')?.usd === 0.03);
t('fallback runs and usage-limit stops don’t count', !row('research', 'gpt') && !row('research', 'qwen'));
t('older than 90 days doesn’t count', !row('coding', 'sonnet'));
t(
  'research first, best model first',
  rows[0].model === 'sonnet' && rows[1].model === 'cheap' && rows[2].kind === 'coding',
  rows.map((r) => r.model),
);
const many = Array.from({ length: 40 }, (_, i) => mk('data', 'local', 'qwen', { updatedAt: now - i * 1000, verdict: i < 30 ? 'good' : 'bad', by: 'user' }));
const r40 = scorecard(many, now)[0];
t(`only the newest ${PER_GROUP} runs of a model on a kind of job count`, r40.runs === PER_GROUP && r40.good === 30 && r40.bad === 0, r40);
t('a failed turn the user still rated good isn’t a failure', scorecard([mk('data', 'local', 'q', { status: 'failed', verdict: 'good', by: 'user' })], now)[0].failed === 0);

// The line Chief reads.
const line = trackRecordLine(rows);
t(
  'Chief’s line names kind, provider:model and the record',
  /research: claude:sonnet \(2 runs, 2 good, 0 bad, ~15 steps, ~2 min\); openrouter:cheap \(2 runs, 0 good, 1 bad, 1 failed, ~10 steps, ~2 min, \$0\.03 total\)\. coding: codex:gpt \(1 run, 1 good/.test(
    line,
  ),
  line,
);
t('one unrated run isn’t shown', trackRecordLine(scorecard([mk('writing', 'claude', 'opus')], now)) === '');
t('nothing to show, no line', trackRecordLine([]) === '');
const big = scorecard(
  Array.from({ length: 200 }, (_, i) => mk('research', 'openrouter', `vendor/model-with-a-long-name-${i}`, { verdict: 'good', by: 'user' })),
  now,
);
const capped = trackRecordLine(big, 1000);
t('the line is capped, and says how many more', capped.length <= 1000 && /\+\d+ more\.$/.test(capped), capped.length);

// Chief's snapshot carries it.
state.agents = [];
state.outcomes = list;
const { snapshot } = await import('./prompts.ts');
t('the snapshot has the track record', snapshot(state).includes('track record, last 90 days'));
state.outcomes = [];
t('and leaves it out when there is none', !snapshot(state).includes('track record'));

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
