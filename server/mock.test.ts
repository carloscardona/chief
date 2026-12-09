// Run with: npm test (or npx tsx server/mock.test.ts)
// The demo (CHIEF_MOCK=1): project names that stop at a sensible place, a builder asked to deploy
// that waits in the approval inbox like a real agent, and a track record filled with past jobs on a
// fresh demo, never in the real ~/.chief.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-mock-test-'));
process.env.CHIEF_MOCK = '1';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 30_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (f()) return true;
    await sleep(20);
  }
  return false;
};

const { projectName, runMockTurn, wantsDeploy } = await import('./mock.ts');

// ---- project names (#1): the empty screen's three examples (read from src/Chat.tsx), and a few others
const src = fs.readFileSync(path.join(import.meta.dirname, '../src/Chat.tsx'), 'utf8');
const SUGGESTIONS = [.../SUGGESTIONS = \[([\s\S]*?)\];/.exec(src)![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
t('the empty screen has three examples', SUGGESTIONS.length === 3, SUGGESTIONS);
const names = SUGGESTIONS.map(projectName);
t('trip example', names[0] === 'Plan a 5-day trip to Lisbon', names[0]);
t('landing page example: no trailing "for"', names[1] === 'Build a landing page', names[1]);
t('standing desk example: no trailing "under"', names[2] === 'Research the best standing desks', names[2]);
t('stops at the first comma', projectName('Write a toast, short and funny') === 'Write a toast', projectName('Write a toast, short and funny'));
t('drops a lead-in and capitalises', projectName('please tidy my inbox') === 'Tidy my inbox', projectName('please tidy my inbox'));
t('never empty', projectName('   ') === 'New project');

// ---- an approval in the demo (#2)
const { state } = await import('./store.ts');
const ap = await import('./approvals.ts');
ap.setBase('http://127.0.0.1:1');
const brief = 'Build a first version of: Build a landing page for my side project and get it ready to deploy';
t('the builder of a deploy request asks', wantsDeploy(brief));
t('its researcher does not', !wantsDeploy('Research for: Build a landing page and get it ready to deploy'));
t('a builder with no deploy does not', !wantsDeploy('Build a first version of: a landing page'));

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-mock-ws-'));
state.projects.push({ id: 'pr_m', name: 'Landing page', description: '', status: 'active', path: cwd, notes: '', createdAt: Date.now(), updatedAt: Date.now() } as any);
const worker = (id: string): any => {
  const a = { id, role: 'worker', name: 'Builder', projectId: 'pr_m', provider: 'mock', activity: '', cwd, status: 'running' };
  state.agents.push(a as any);
  return a;
};
async function turn(agent: any, answer: 'approve' | 'deny' | null) {
  const events: any[] = [];
  const h = runMockTurn({ provider: 'mock', role: 'worker', prompt: brief, systemPrompt: '', cwd, resume: false, autonomy: 'auto', permit: ap.permitFor(agent), onEvent: (e) => events.push(e) });
  let asked: any;
  if (answer) {
    await until(() => !!(asked = state.approvals.find((a) => a.agentId === agent.id && a.status === 'pending')));
    if (asked) ap.decide(asked.id, answer);
  }
  await h.done;
  return { events, asked, report: events.find((e) => e.kind === 'result')?.text ?? '' };
}

t('the demo agent gets the approval path', typeof ap.permitFor(worker('ag_probe')) === 'function');
const yes = await turn(worker('ag_yes'), 'approve');
t('the push waits in the inbox, with policy.ts’s reason', /Pushes code to a remote/.test(yes.asked?.reason ?? ''), yes.asked?.reason);
t('approved: the push runs and the agent carries on', yes.events.some((e) => e.kind === 'tool_result' && /main -> main/.test(e.output)) && /deployed with your OK/.test(yes.report), yes.report);

const no = await turn(worker('ag_no'), 'deny');
t('declined: the push doesn’t run', !no.events.some((e) => e.kind === 'tool_result' && /main -> main/.test(e.output)));
t('declined: the agent stops and says so', /did \*\*not\*\* deploy it: you didn’t approve it/.test(no.report), no.report);

state.settings.approvals = 'off';
const off = await turn(worker('ag_off'), null);
t('approvals off: refused, nothing asked', !off.asked && /did \*\*not\*\* deploy/.test(off.report), off.report);

// ---- the track record (#3)
const { seedDemo, demoOutcomes } = await import('./demoSeed.ts');
const { reportCard } = await import('../shared/grades.ts');
t('never in the real ~/.chief', seedDemo(path.join(os.homedir(), '.chief')) === 0 && state.outcomes.length === 0);
const added = seedDemo();
t('a fresh demo gets a few dozen past jobs', added >= 30 && added <= 60, added);
t('not again once it has a track record', seedDemo() === 0 && state.outcomes.length === added);
const rows = reportCard(state.outcomes);
t('every kind has both months', rows.length >= 4 && rows.every((r) => r.now.jobs > 0 && r.before.jobs > 0), rows.length);
t(
  'graded, not waiting',
  rows.every((r) => r.now.graded === r.now.jobs && r.before.graded === r.before.jobs),
);
t('some kinds better, some worse', rows.some((r) => r.now.rate! > r.before.rate!) && rows.some((r) => r.now.rate! < r.before.rate!));
const early = new Date(new Date().getFullYear(), new Date().getMonth(), 1, 9).getTime();
const firstDay = reportCard(demoOutcomes(early), early, early);
t(
  'opened on the 1st: still two months',
  firstDay.every((r) => r.now.jobs > 0 && r.before.jobs > 0),
);
t(
  'no job in the future',
  demoOutcomes().every((o) => o.at <= Date.now() && o.updatedAt <= Date.now()),
);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
