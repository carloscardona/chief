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

fs.rmSync(process.env.CHIEF_HOME!, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
