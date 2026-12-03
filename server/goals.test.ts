// Run with: npx tsx server/goals.test.ts
// Goals (goals.ts, goalTools.ts): the measure is read by plain code when the source gives a number,
// by the cheapest model only when it doesn't, never when nothing changed, and every reading is
// checked; bots can't set or change goals.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-goals-test-'));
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

const { state } = await import('./store.ts');
const oneShot = await import('./oneShot.ts');
const w = await import('./watches.ts');
const g = await import('./goals.ts');
const { goalTools, guard } = await import('./goalTools.ts');
const { snapshot } = await import('./prompts.ts');

// Stand-ins: the page the number is read from, and the models.
let page = '42';
w.sources.page = async () => {
  if (page === 'FAIL') throw new Error('the site is down');
  return page;
};
const ready = { installed: true, loggedIn: true, version: '', detail: '', models: ['qwen'] };
state.health = { claude: { ...ready }, codex: { ...ready }, local: { ...ready } } as any;
let asked = 0;
let answer: any = { value: 7 };
oneShot.models.local = async (prompt) => {
  asked++;
  return JSON.stringify(answer) + (prompt.includes('MEASURE: subscribers on the newsletter') ? '' : ' wrong measure');
};
oneShot.models.claude = oneShot.models.codex = async () => {
  asked++;
  return JSON.stringify(answer);
};

// ---- numbers by code
t('a bare number is read by code', g.numberFrom(' 1,234 ') === 1234);
t('a JSON list counts its items', g.numberFrom('[{"id":1},{"id":2},{"id":3}]') === 3);
t('a JSON count is used as it is', g.numberFrom('{"resultSizeEstimate": 17, "messages": []}') === 17 && g.numberFrom('{"total":"250"}') === 250);
t('text that needs reading gives none', g.numberFrom('You have 12 unread emails') === undefined && g.numberFrom('{"name":"x"}') === undefined);

// ---- making a goal
const make = (o: any) => goalTools.create_goal.run({ title: 'Subscribers', measure: 'subscribers on the newsletter', target_op: 'at_least', target: 5000, url: 'https://example.com/stats', ...o });
const first: any = await make({});
const goal = state.goals.find((x) => x.id === first.id)!;
t('a goal is made with its first reading, by code, and no model', goal.readings.length === 1 && goal.readings[0].value === 42 && goal.readings[0].by === 'code' && asked === 0, goal.readings);
t('it gets the default budget and plan day', goal.budget.jobsPerWeek === 5 && goal.budget.usdPerWeek === 0 && goal.planDay === 1);
page = 'FAIL';
t('a goal whose measure can’t be read isn’t made', (await throws(() => make({ title: 'Broken' }), /couldn’t be read.*site is down/)) && !state.goals.some((x) => x.title === 'Broken'));
page = '42';
t('a target needs a number and a direction', (await throws(() => make({ target: 'lots' }), /target number/)) && (await throws(() => make({ target_op: 'more' }), /at_least or at_most/)));
t('a budget out of range is refused', await throws(() => make({ jobs_per_week: 80 }), /between 0 and 50/));

// ---- readings
t('an unchanged source keeps the last value without asking a model', (await g.readGoal(goal)) === 'Unchanged: 42' && goal.readings.length === 2 && asked === 0);
page = 'The newsletter has 4,310 subscribers this morning.';
const r = await g.readGoal(goal);
t('text that needs reading goes to the cheapest model, which is told the measure', r === 'Read 7' && asked === 1 && goal.readings.at(-1)!.by === 'model', r);
answer = { value: 9_000_000 };
page = 'The newsletter has 9 million subscribers?';
t('a reading far off the last one is refused as a misreading', (await g.readGoal(goal)) === 'Couldn’t read' && /misreading/.test(goal.lastProblem ?? '') && goal.readings.at(-1)!.value === 7);
answer = { value: null, why: 'no subscriber count on the page' };
page = 'Maintenance';
t('the model saying the number isn’t there is a problem, not a reading', (await g.readGoal(goal)) === 'Couldn’t read' && /no subscriber count/.test(goal.lastProblem ?? ''));
answer = { value: 'many' };
page = 'Lots of subscribers';
t('an answer that isn’t a number is refused', (await g.readGoal(goal)) === 'Couldn’t read' && /isn’t a number/.test(goal.lastProblem ?? ''));

// ---- by hand
const manual: any = await goalTools.create_goal.run({ title: 'Weight', measure: 'body weight', unit: 'kg', target_op: 'at_most', target: 80, start: 86 });
const m = state.goals.find((x) => x.id === manual.id)!;
t('a goal recorded by hand starts from the number given', m.readings[0].value === 86 && m.measure.source.kind === 'manual');
t('…and needs that number', await throws(() => goalTools.create_goal.run({ title: 'X', measure: 'y', target_op: 'at_most', target: 1 }), /starting number/));
goalTools.record_goal_reading.run({ goal_id: m.id, value: 84.5, note: 'scale this morning' });
t('Chief records a reading with where it came from', m.readings.at(-1)!.value === 84.5 && m.readings.at(-1)!.by === 'chief' && m.readings.at(-1)!.note === 'scale this morning');
t('a hand reading is checked too', await throws(() => goalTools.record_goal_reading.run({ goal_id: m.id, value: 900_000 }), /misreading/));

// ---- describing
m.readings[0].at = Date.now() - 8 * 86_400_000;
const d: any = goalTools.list_goals.run({});
const md = d.goals.find((x: any) => x.id === m.id);
t(
  'a goal says where it stands and which way it’s moving',
  md.now === '84.50 kg' && md.target === 'at most 80 kg' && /down 1\.50 kg this week \(toward the target\)/.test(md.trend) && md.met === false,
  md,
);
t('Chief’s snapshot lists active goals with the trend', /goal gl_\w+ "Weight" now 84\.5, target at most 80 kg, down/.test(snapshot(state)));
goalTools.update_goal.run({ goal_id: m.id, status: 'paused', jobs_per_week: 2 });
t('a goal can be paused and its budget changed', m.status === 'paused' && m.budget.jobsPerWeek === 2 && /\[PAUSED\] "Weight"/.test(snapshot(state)));

// ---- bots
guard.inBotTurn = () => true;
t('a bot can’t set a goal', await throws(() => make({ title: 'From a bot' }), /bot asked/));
t('…or change one', await throws(() => goalTools.update_goal.run({ goal_id: m.id, status: 'active' }), /bot asked/));
t('…or record a reading', await throws(() => goalTools.record_goal_reading.run({ goal_id: m.id, value: 80 }), /bot asked/));
guard.inBotTurn = () => false;

// ---- weeks
t(
  'a week starts on its Monday',
  g.weekOf(new Date('2026-12-03T10:00').getTime()) === '2026-11-30' &&
    g.weekOf(new Date('2026-12-06T23:00').getTime()) === '2026-11-30' &&
    g.weekOf(new Date('2026-12-07T00:30').getTime()) === '2026-12-07',
);

goalTools.delete_goal.run({ goal_id: m.id });
t('a goal can be removed', !state.goals.some((x) => x.id === m.id));

// ---- keep goals, and numbers that restart
const plans = await import('./goalPlans.ts');
const at = (x: string) => new Date(x).getTime();
t(
  'a number that restarts can’t be a reach goal',
  await throws(() => goalTools.create_goal.run({ title: 'R', measure: 'x', target_op: 'at_least', target: 1, start: 0, kind: 'reach', resets: 'month' }), /is a keep goal/),
);
t('a goal is reach or keep', await throws(() => goalTools.create_goal.run({ title: 'R', measure: 'x', target_op: 'at_least', target: 1, start: 0, kind: 'hold' }), /reach .* or keep/));
const inbox: any = await goalTools.create_goal.run({ title: 'Inbox', measure: 'unread client emails', target_op: 'at_most', target: 20, start: 35, kind: 'keep' });
const ib = state.goals.find((x) => x.id === inbox.id)!;
goalTools.record_goal_reading.run({ goal_id: ib.id, value: 18 });
t('a keep goal isn’t marked met when it gets there', ib.status === 'active' && !ib.metAt);
t('…and says it’s in range', (goalTools.list_goals.run({}) as any).goals.find((x: any) => x.id === ib.id).in_range === true);
t('a keep goal in range isn’t raised', plans.offTrack(ib) === '');
goalTools.record_goal_reading.run({ goal_id: ib.id, value: 26 });
t('a keep goal out of range is raised', /out of range: now 26, keep it at most 20/.test(plans.offTrack(ib)));
t('a keep goal can’t be marked met', await throws(() => goalTools.update_goal.run({ goal_id: ib.id, status: 'met' }), /never met/));

const rev: any = await goalTools.create_goal.run({ title: 'Revenue', measure: 'revenue this month', unit: '$', target_op: 'at_least', target: 10000, start: 0, resets: 'month' });
const rv = state.goals.find((x) => x.id === rev.id)!;
t('a number that restarts makes a keep goal by itself', rv.kind === 'keep' && rv.resets === 'month');
rv.readings = [{ at: at('2026-12-15T09:00'), value: 2000, by: 'user' }];
t(
  'halfway through the month and well short: behind pace',
  /behind pace: 50% through the month.*about 5000 \$ expected by now/.test(plans.offTrack(rv, at('2026-12-16T12:00'))),
  plans.offTrack(rv, at('2026-12-16T12:00')),
);
rv.readings = [{ at: at('2026-12-15T09:00'), value: 6000, by: 'user' }];
t('ahead of pace: not raised', plans.offTrack(rv, at('2026-12-16T12:00')) === '' && /on pace/.test(g.trendText(rv, at('2026-12-16T12:00'))));
rv.readings = [{ at: at('2026-12-04T09:00'), value: 500, by: 'user' }];
t('early in the month a small number isn’t raised yet', plans.offTrack(rv, at('2026-12-05T12:00')) === '');
rv.readings = [{ at: at('2026-12-31T18:00'), value: 12000, by: 'user' }];
t('reaching it mid-period isn’t “met”: the month restarts', rv.status === 'active' && /target reached so far/.test(g.trendText(rv, at('2026-12-31T20:00'))));
t('the drop when a new month starts isn’t off track', plans.offTrack(rv, at('2027-01-02T09:00')) === '' && /no reading this month yet/.test(g.trendText(rv, at('2027-01-02T09:00'))));
rv.readings = [{ at: at('2026-12-31T18:00'), value: 8000, by: 'user' }];
t('a month that ended short is raised in the first days of the next', /last month ended at 8000, short of at least 10000 \$/.test(plans.offTrack(rv, at('2027-01-02T09:00'))));
t('…once, not all month', plans.offTrack(rv, at('2027-01-06T09:00')) === '');

const gym: any = await goalTools.create_goal.run({ title: 'Workouts', measure: 'workouts this week', target_op: 'at_least', target: 4, start: 0, resets: 'week' });
const gy = state.goals.find((x) => x.id === gym.id)!;
gy.readings = [{ at: at('2026-12-03T08:00'), value: 1, by: 'user' }];
t('workouts: 1 by Thursday is behind pace for 4', /behind pace/.test(plans.offTrack(gy, at('2026-12-03T12:00'))));
gy.readings = [{ at: at('2026-12-03T08:00'), value: 4, by: 'user' }];
t('…4 by Thursday is the week done, and the goal keeps going', plans.offTrack(gy, at('2026-12-03T12:00')) === '' && gy.status === 'active');
t('Chief’s brief says it’s a keep goal that restarts', /keep it there; the number restarts each week/.test(plans.planBrief(gy)));
t(
  'a reach goal already past its target isn’t made, and Chief is told why',
  await throws(() => goalTools.create_goal.run({ title: 'Newsletter', measure: 'subscribers', target_op: 'at_least', target: 100, start: 120 }), /already at 120, past the target.*keep goal/),
);
const old2: any = await goalTools.create_goal.run({ title: 'Newsletter', measure: 'subscribers', target_op: 'at_least', target: 100, start: 90 });
const ol = state.goals.find((x) => x.id === old2.id)!;
goalTools.record_goal_reading.run({ goal_id: ol.id, value: 104 });
t('a reach goal that gets there is met', ol.status === 'met');
goalTools.update_goal.run({ goal_id: ol.id, kind: 'keep' });
t('turning a met goal into a keep goal makes it active again', ol.kind === 'keep' && ol.status === 'active');

// ---- what a goal has cost, from the track record
{
  const { recordOutcome } = await import('./outcomes.ts');
  const { goalTotals, totalsText, workTime } = await import('../shared/goals.ts');
  const cost: any = await goalTools.create_goal.run({ title: 'Inbox', measure: 'unread client emails', target_op: 'at_most', target: 20, start: 40 });
  const cg = state.goals.find((x) => x.id === cost.id)!;
  t('a goal with no jobs says so', totalsText(goalTotals(cg, state.outcomes, state.agents)) === 'No jobs finished yet');
  const job = (id: string, goalId: string | undefined, o: any = {}) =>
    ({ id, name: id, role: 'worker', provider: 'openrouter', costUsd: 0, tokensIn: 0, tokensOut: 0, toolCalls: 3, createdAt: Date.now(), goalId, ...o }) as any;
  recordOutcome(job('w1', cg.id, { tokensIn: 30_000, tokensOut: 10_000, costUsd: 0.25 }), 'done', 90, 'm');
  recordOutcome(job('w2', cg.id, { tokensIn: 5_000, tokensOut: 5_000, costUsd: 0.05 }), 'failed', 30, 'm');
  recordOutcome(job('w3', 'gl_other', { tokensIn: 999_000 }), 'done', 600, 'm');
  t('a job’s record names its goal', state.outcomes.find((o) => o.agentId === 'w1')?.goalId === cg.id);
  // A job recorded before records named goals still counts through the goal's week.
  recordOutcome(job('w0', undefined, { provider: 'claude', tokensIn: 10_000 }), 'done', 60, 'm');
  cg.week.agentIds.push('w0');
  const old = state.outcomes.find((o) => o.agentId === 'w1')!;
  old.updatedAt = Date.now() - 2 * 86_400_000;
  state.outcomes.find((o) => o.agentId === 'w0')!.updatedAt = Date.now() - 2 * 86_400_000;
  const tot = goalTotals(cg, state.outcomes, state.agents);
  t('totals add up the goal’s jobs only: hours, tokens, money', tot.jobs === 3 && tot.minutes === 180 && tot.tokens === 60_000 && tot.usd === 0.3, tot);
  t('…and the share graded good (a failed job is bad)', tot.graded === 3 && tot.good === 2 && Math.round(tot.rate! * 100) === 67, tot);
  t('…in one plain line', totalsText(tot) === '3 jobs so far: 3 hours of work, 60k tokens, $0.30 on paid models, 2 of 3 graded good (67%)', totalsText(tot));
  t('short work shows in minutes, not as 0', workTime(0.2) === 'under a minute' && workTime(0.8) === '1 minute' && workTime(2.4) === '2 minutes' && workTime(45) === '45 minutes');
  t('…and in hours from an hour up', workTime(60) === '1 hour' && workTime(150) === '2.5 hours');
  t('a goal of short jobs adds them up in minutes', totalsText({ jobs: 3, minutes: 2.4, tokens: 0, usd: 0, graded: 0, good: 0 }) === '3 jobs so far: 2 minutes of work, none graded yet');
  t('the user’s verdict counts', (old.verdict = 'bad') && (old.by = 'user') && goalTotals(cg, state.outcomes).good === 1);
  t('Chief sees it in the goal’s detail', /^3 jobs so far/.test(String(g.describeGoal(cg).so_far)));
}

fs.rmSync(process.env.CHIEF_HOME!, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
