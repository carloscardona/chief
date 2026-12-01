// Run with: npx tsx server/goalPlans.test.ts
// A goal's week (goalPlans.ts): no job without a plan the user approved in the app, at most the
// week's jobs, paid models only within the money allowed, and a plan approved only through the
// app's route (behind the launch key), never through a tool.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-goalplans-test-'));
process.env.CHIEF_MOCK = '1';
let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${JSON.stringify(got)}`);
};
const throws = async (fn: () => unknown, re: RegExp) => {
  try {
    await fn();
    return false;
  } catch (e: any) {
    return re.test(String(e?.message ?? e));
  }
};

const { state, readEvents } = await import('./store.ts');
const g = await import('./goals.ts');
const plans = await import('./goalPlans.ts');
const { goalTools } = await import('./goalTools.ts');
const { tools } = await import('./tools.ts');
const { goalRouter } = await import('./listRoutes.ts');
const k = await import('./uiKey.ts');

const made: any = await goalTools.create_goal.run({ title: 'Inbox under 20', measure: 'unread client emails', target_op: 'at_most', target: 20, start: 35 });
const goal = state.goals.find((x) => x.id === made.id)!;
const spawn = (o: any = {}) => tools.spawn_agent.run({ name: 'Inbox sorter', prompt: 'Sort the inbox', why_model: 'everyday work', goal_id: goal.id, ...o });
const chat = () => readEvents('pm').map((e) => e.text ?? '');
const woken: string[] = [];
plans.wake.pm = (text: string) => void woken.push(text);

// ---- no plan, no jobs
t('a goal with no plan this week starts no job', await throws(() => spawn(), /no plan for this week.*propose_goal_plan/));
t('a plan needs steps', await throws(() => goalTools.propose_goal_plan.run({ goal_id: goal.id, steps: [] }), /at least one step/));
t('…and at most 10', await throws(() => goalTools.propose_goal_plan.run({ goal_id: goal.id, steps: Array(11).fill('x') }), /at most 10/));
goalTools.propose_goal_plan.run({ goal_id: goal.id, steps: ['Archive newsletters', 'Draft replies to the 5 oldest client emails'] });
t('Chief’s plan waits for the user, who sees it in the chat', goal.plan?.status === 'draft' && chat().some((x) => /ready for your OK in Goals:\n1\. Archive newsletters/.test(x)));
t('a draft plan starts no job', await throws(() => spawn(), /waiting for the user’s approval/));

// ---- approving: only the app's route, never a tool
t('no tool can approve or decide a plan', !Object.keys(tools).some((n) => /approve|decide|decline/.test(n)));
const app = express();
app.use(express.json());
app.use((req, res, next) => (k.keyGate(req, res, false) ? undefined : next()));
app.use('/api', goalRouter);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
const key = k.newKey();
k.setUiKey(key);
const post = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}/api/goals/${goal.id}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
t('a script without the launch key can’t approve the plan', (await post({ action: 'approve-plan' })).status === 401 && goal.plan?.status === 'draft');
t(
  '…nor with the path in other letters',
  (await fetch(`${base}/API/goals/${goal.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"approve-plan"}' })).status === 401,
);
t('the user approves it in the app', (await post({ action: 'approve-plan' }, { 'x-chief-key': key })).status === 200 && goal.plan?.status === 'approved');
t(
  '…and Chief is told to start the week’s jobs with the goal id',
  woken.some((x) => new RegExp(`approved this week’s plan for goal ${goal.id}.*goal_id ${goal.id}`).test(x)),
);
t('a plan can’t be answered twice', (await post({ action: 'decline-plan' }, { 'x-chief-key': key })).status === 400);

// ---- a job has to say which goal it's for
const other = (o: any = {}) => tools.spawn_agent.run({ name: 'Other work', prompt: 'Tidy the folder', why_model: 'everyday work', project_id: goal.projectId, ...o });
t('a job where a goal is active must name it or say "none"', await throws(() => other(), new RegExp(`active goal.*${goal.id}.*"none"`)));
t('…so a job Chief forgets to name isn’t left uncounted', !state.agents.some((a) => a.name === 'Other work'));
t('an unknown goal id is refused', await throws(() => other({ goal_id: 'gl_nope' }), /No goal with id gl_nope/));
const jobsBefore = goal.week.jobs;
const free: any = other({ goal_id: 'none' });
t('"none" starts other work, not counted against the goal', !!free.agent_id && goal.week.jobs === jobsBefore && !state.agents.find((a) => a.id === free.agent_id)?.goalId);
Object.assign(goal, { status: 'paused' });
t('a paused goal doesn’t hold up other work', !!(other() as any).agent_id);
Object.assign(goal, { status: 'active' });

// ---- the week's budget
goal.budget.jobsPerWeek = 2;
const first: any = spawn();
const agent = state.agents.find((a) => a.id === first.agent_id)!;
t('with the plan approved, a job starts and is counted against the goal', agent.goalId === goal.id && goal.week.jobs === 1 && goal.week.agentIds.includes(agent.id));
spawn({ name: 'Reply drafter' });
t('the last job of the week is pointed out', goal.week.jobs === 2 && chat().some((x) => /last of its 2 jobs this week/.test(x)));
t('a job past the week’s budget is refused, in plain words', await throws(() => spawn(), /used all 2 of its jobs this week/));
t('a job for the goal works in the goal’s project', agent.projectId === goal.projectId);
goal.budget.jobsPerWeek = 5;
// (Demo mode runs every job on the mock provider, so the paid-model checks are made on goalAllows itself.)
t('a paid model needs money in the goal’s budget', /no budget for paid models/.test(plans.goalAllows(goal, { provider: 'openrouter' })) && plans.goalAllows(goal, { provider: 'claude' }) === '');

// ---- money
goal.budget.usdPerWeek = 1;
state.spending.push({ at: Date.now(), agentId: agent.id, agent: agent.name, provider: 'openrouter', model: 'x', usd: 1.4 });
t('paid models stop once the week’s money is spent', /spent its \$1 for paid models/.test(plans.goalAllows(goal, { provider: 'openrouter' })) && goal.week.usd === 1.4);
plans.checkSpending(goal);
t('a goal that overspent pauses itself and says why', goal.status === 'paused' && chat().some((x) => /Goal paused: Inbox under 20.*\$1\.40/s.test(x)));
t('a paused goal starts no job', await throws(() => spawn(), /is paused/));
goal.status = 'active';

// ---- a new week
const nextWeek = Date.now() + 7 * 86_400_000;
t('a new week starts with no plan and a fresh count', /no plan for this week/.test(plans.goalAllows(goal, { provider: 'claude' }, nextWeek)) && goal.week.jobs === 0 && goal.week.usd === 0);

// ---- declining, replacing
goalTools.propose_goal_plan.run({ goal_id: goal.id, steps: ['Unsubscribe from 10 lists'] });
plans.decidePlan(goal, false);
t('a declined plan starts no job, and Chief is told to ask what to change', (await throws(() => spawn(), /declined this week’s plan/)) && woken.some((x) => /declined this week’s plan/.test(x)));
goalTools.propose_goal_plan.run({ goal_id: goal.id, steps: ['Unsubscribe from 5 lists'] });
t('a new plan for the week needs approving again', goal.plan?.status === 'draft' && goal.plan.steps[0] === 'Unsubscribe from 5 lists');

// ---- when Chief is asked to plan
const at = (s: string) => new Date(s).getTime();
const fresh: any = await goalTools.create_goal.run({ title: 'Newsletter', measure: 'subscribers', target_op: 'at_least', target: 5000, start: 4200, plan_day: 3 });
const ng = state.goals.find((x) => x.id === fresh.id)!;
t('not before the plan day', !plans.planDue(ng, at('2026-12-01T10:00')));
t('not before 8 in the morning on it', !plans.planDue(ng, at('2026-12-02T07:30')));
t('on the plan day', plans.planDue(ng, at('2026-12-02T09:00')));
t('…or later in the week, if the Mac slept through it', plans.planDue(ng, at('2026-12-05T09:00')));
ng.planAsked = g.weekOf(at('2026-12-02T09:00'));
t('only once a week', !plans.planDue(ng, at('2026-12-03T09:00')));
t(
  'Chief’s brief has the number, target, trend and budget',
  /now 4200, target at least 5000.*Budget this week: 5 jobs, no paid models.*start no jobs for this goal until they do/s.test(plans.planBrief(ng)),
);

// ---- check-ins lead with goals
const { review } = await import('./checkins.ts');
const items = (section: string) => review().find((x) => x.section === section)?.items ?? [];
t(
  'a check-in starts with goals',
  review()[0]?.section.startsWith('Goals'),
  review().map((x) => x.section),
);
t(
  '…including a plan waiting for the user',
  items('Goals: plans waiting for the user’s OK').some((x) => x.includes(goal.id) && /remind the user to approve/.test(x)),
);
const slow: any = await goalTools.create_goal.run({ title: 'Readers', measure: 'weekly readers', target_op: 'at_least', target: 100, start: 50 });
const sg = state.goals.find((x) => x.id === slow.id)!;
goalTools.record_goal_reading.run({ goal_id: sg.id, value: 50 });
goalTools.record_goal_reading.run({ goal_id: sg.id, value: 45 });
t('one step the wrong way isn’t off track yet', !plans.offTrack(sg));
goalTools.record_goal_reading.run({ goal_id: sg.id, value: 40 });
t('two steps the wrong way are, and the check-in says so', !!plans.offTrack(sg) && items('Goals off track').some((x) => x.includes(sg.id) && /next week’s plan/.test(x)));
for (const r of sg.readings) r.at -= 8 * 86_400_000;
t(
  'a goal recorded by hand with no number for a week is raised',
  items('Goals off track').some((x) => x.includes(sg.id) && /no reading since 8 days ago.*ask the user/.test(x)),
);
goal.week.jobs = goal.budget.jobsPerWeek;
t(
  'a goal out of jobs for the week is raised',
  items('Goals out of jobs this week').some((x) => x.includes(goal.id)),
);
goalTools.record_goal_reading.run({ goal_id: sg.id, value: 120 });
t('reaching the target marks the goal met and tells the user', sg.status === 'met' && !!sg.metAt && chat().some((x) => /Goal met: Readers.*120, target at least 100/s.test(x)));
t(
  '…and the next check-in mentions it',
  items('Goals met').some((x) => x.includes(sg.id)),
);
t('a met goal starts no more jobs', /is met/.test(plans.goalAllows(sg, { provider: 'claude' })));
goalTools.update_goal.run({ goal_id: sg.id, status: 'active' });
goalTools.record_goal_reading.run({ goal_id: sg.id, value: 125 });
t('a goal resumed to keep it there isn’t marked met again each reading', sg.status === 'active');
t(
  'nothing about goals once there’s nothing to say',
  (() => {
    for (const x of state.goals) x.status = 'stopped';
    return !review().some((x) => x.section.startsWith('Goals') && x.section !== 'Goals met');
  })(),
);

server.close();
fs.rmSync(process.env.CHIEF_HOME!, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
