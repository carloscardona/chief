// Run with: npx tsx server/spending.test.ts
// Money spent per use, by project: what counts, the periods, and earlier OpenRouter agents.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-spending-test-'));
process.env.CHIEF_HOME = home;

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

// A state file from before spending was kept: OpenRouter agents carry their own cost.
const day = 24 * 3600_000;
const now = Date.now();
fs.writeFileSync(
  path.join(home, 'state.json'),
  JSON.stringify({
    projects: [{ id: 'p1', name: 'Las Vegas', description: '', status: 'active', path: '/tmp', notes: '', createdAt: now, updatedAt: now }],
    agents: [
      { id: 'a1', role: 'worker', name: 'Ramen researcher', provider: 'openrouter', activeModel: 'tencent/hy4-flash', costUsd: 0.0036, endedAt: now - 1000, projectId: 'p1' },
      { id: 'a2', role: 'worker', name: 'Claude worker', provider: 'claude', costUsd: 1.25, endedAt: now },
      { id: 'a3', role: 'worker', name: 'Free model', provider: 'openrouter', costUsd: 0, endedAt: now },
      { id: 'a4', role: 'worker', name: 'Errand', provider: 'openrouter', model: 'qwen/qwen4-max', costUsd: 0.05, endedAt: now - 40 * day },
    ],
  }),
);

const { state } = await import('./store.ts');
const { summarize, fmtUsd } = await import('../shared/spending.ts');

t(
  'earlier OpenRouter agents count once; subscription and free ones don’t',
  state.spending.length === 2 && state.spending.every((e) => e.provider === 'openrouter') && !state.spending.some((e) => e.agentId === 'a2' || e.agentId === 'a3'),
  state.spending.map((e) => e.agentId),
);
const p1 = summarize(state.spending, 'p1', now);
t('a project’s spending', Math.abs(p1.total - 0.0036) < 1e-9 && p1.turns === 1 && p1.byModel[0].model === 'tencent/hy4-flash', p1);
const errands = summarize(state.spending, 'errands', now);
t('errands: work outside any project', Math.abs(errands.total - 0.05) < 1e-9);
const all = summarize(state.spending, null, now);
t('everything, by project, highest first', Math.abs(all.total - 0.0536) < 1e-9 && all.byProject[0].projectId === null && all.byProject[1].projectId === 'p1', all.byProject);
t('this month leaves out older spending', Math.abs(all.month - 0.0036) < 1e-9, all.month);
t('today', Math.abs(all.today - 0.0036) < 1e-9 || new Date(now - 1000).getDate() !== new Date(now).getDate());
t('nothing spent: empty', summarize([], null).turns === 0 && summarize(undefined, 'p1').total === 0);
t('amounts read sensibly', fmtUsd(0.0036) === '$0.0036' && fmtUsd(0.42) === '$0.42' && fmtUsd(12.3) === '$12.30' && fmtUsd(0) === '$0', [fmtUsd(0.0036), fmtUsd(0.42), fmtUsd(12.3)]);

// Chief is told, in plain terms.
const { snapshot } = await import('./prompts.ts');
const snap = snapshot(state);
t(
  'Chief sees spending by project',
  /money spent per use \(OpenRouter and Stav only;.*this month \$0\.0036, all time \$0\.05; by project: errands and the main chat \$0\.05, Las Vegas \$0\.0036/.test(snap),
  snap.match(/money spent per use[^\n]*/)?.[0],
);

// Kept after the agent is cleared from the list.
const { deleteAgent } = await import('./agents.ts');
deleteAgent('a1');
t('clearing an agent keeps its spending', summarize(state.spending, 'p1', now).turns === 1 && !state.agents.some((a) => a.id === 'a1'));

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
