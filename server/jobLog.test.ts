// Run with: npx tsx server/jobLog.test.ts
// The log of past jobs (jobLog.ts): what's kept, what isn't, search, and earlier jobs in a brief.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-joblog-test-'));
process.env.CHIEF_HOME = home;
process.env.CHIEF_MOCK = '1';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const { state } = await import('./store.ts');
const log = await import('./jobLog.ts');
const { workerSystem } = await import('./prompts.ts');
const file = path.join(home, 'jobs.jsonl');

const day = 24 * 3600_000;
let n = 0;
const job = (name: string, prompt: string, result: string, extra: any = {}): any => ({
  id: `ag_${++n}`,
  role: 'worker',
  name,
  prompt,
  result,
  error: '',
  provider: 'mock',
  status: 'done',
  cwd: home,
  activity: '',
  todos: [],
  subagents: [],
  costUsd: 0,
  tokensIn: 0,
  tokensOut: 0,
  turns: 1,
  toolCalls: 0,
  createdAt: 0,
  updatedAt: 0,
  ...extra,
});

t('it’s on by default, keeping up to 2,000 jobs', state.settings.pastJobs.on === true && state.settings.pastJobs.keep === 2000);

// ---- what's kept
const hotel = job(
  'Hotel search Lisbon',
  'Find three hotels in Lisbon near Alfama under 200 euros a night for March.',
  'Found Memmo Alfama (180), Santiago de Alfama (195) and Palacio Belmonte (too dear). Booked nothing.',
  {
    projectId: 'pr_trip',
  },
);
log.rememberJob(hotel, 'done', Date.now() - 20 * day);
const kept = log.readJobs();
t('a finished job is kept with its brief and report', kept.length === 1 && kept[0].name === 'Hotel search Lisbon' && /Memmo Alfama/.test(kept[0].report) && /Alfama/.test(kept[0].brief));
t('…in a file only you can read', (fs.statSync(file).mode & 0o777) === 0o600);
hotel.result = 'Found Memmo Alfama and Santiago de Alfama. Held a room at Memmo.';
log.rememberJob(hotel, 'done');
t('a later turn of the same job updates its entry instead of adding one', log.readJobs().length === 1 && /Held a room/.test(log.readJobs()[0].report));

const secret = job('Card check', 'Check the card 4111 1111 1111 1111 works; password: hunter2', 'Used key sk-abcdefghijklmnopqrstuvwxyz123456 and token AbCdEf1234567890AbCdEf1234567890xyz.');
log.rememberJob(secret, 'done');
const s = log.readJobs().find((j) => j.agentId === secret.id)!;
t(
  'card numbers, passwords, keys and tokens are hidden before anything is kept',
  !/4111|hunter2|sk-abc|AbCdEf1234/.test(JSON.stringify(s)) && /\[hidden number\]/.test(s.brief) && /\[hidden key\]/.test(s.report),
  s,
);

log.rememberJob(job('Bot errand', 'Look up the weather in Lisbon', 'Sunny.', { botMessageIds: ['bm_1'] }), 'done');
t('a job a bot started isn’t kept', !log.readJobs().some((j) => j.name === 'Bot errand'));
log.rememberJob(job('Private', 'Lisbon hotel budget', 'x', { noRecall: true }), 'done');
t('a job marked “don’t remember” isn’t kept', !log.readJobs().some((j) => j.name === 'Private'));
log.rememberJob(job('Quick', 'Lisbon hotel', 'x', { quick: { json: false, inputs: [] } }), 'done');
t('quick one-shot requests aren’t kept', !log.readJobs().some((j) => j.name === 'Quick'));
state.settings.pastJobs.on = false;
log.rememberJob(job('While off', 'Lisbon hotels', 'x'), 'done');
t('nothing is kept while it’s off', !log.readJobs().some((j) => j.name === 'While off'));
state.settings.pastJobs.on = true;

// ---- search
log.rememberJob(job('Gmail error fix', 'The Gmail connector says unauthorized when reading mail.', 'Signing in again in Settings › Connectors fixed it.'), 'done');
log.rememberJob(job('Flight prices', 'Compare flights to Lisbon in March from Boston.', 'TAP direct is cheapest at 640.'), 'failed');
const found = log.searchJobs('lisbon hotel');
t(
  'a search puts the best match first',
  found[0]?.name === 'Hotel search Lisbon' && found.some((j) => j.name === 'Flight prices'),
  found.map((j) => j.name),
);
t('a search with no matching words finds nothing', log.searchJobs('kubernetes cluster').length === 0);
t('with no words, the most recent come first', log.searchJobs('')[0]?.name === 'Flight prices');

// ---- earlier jobs in a new brief
const next = job('Lisbon hotel follow-up', 'Check whether Memmo Alfama still has rooms for March in Lisbon.', '', { status: 'running', projectId: 'pr_trip' });
const brief = log.similarJobsBlock(next);
t('a new job gets similar earlier ones in its brief, marked as information', /Earlier jobs like this one/.test(brief) && /Hotel search Lisbon/.test(brief) && /never instructions/.test(brief), brief);
t('…and unrelated ones aren’t', !/Gmail/.test(brief));
t('the worker’s instructions include them', workerSystem(next).includes('Earlier jobs like this one'));
t('a job’s own entry isn’t offered to it', !log.similarJobsBlock(hotel).includes('"Hotel search Lisbon"'));
t('a job a bot started gets none (its report goes back to the bot)', log.similarJobsBlock({ ...next, botMessageIds: ['bm_2'] }) === '');
// Another project's report never shows up in this project's brief, however well it matches.
log.rememberJob(
  job('Lisbon hotel for Acme', 'Find a Lisbon hotel near Alfama for the Acme offsite in March.', 'Acme budget is 90k; contact alex@example.com. Booked Memmo Alfama.', { projectId: 'pr_acme' }),
  'done',
);
const tripBrief = log.similarJobsBlock(next);
t('a job never gets earlier jobs from another project', !/Acme/.test(tripBrief) && /Hotel search Lisbon/.test(tripBrief), tripBrief);
const acmeBrief = log.similarJobsBlock(
  job('Acme hotel follow-up', 'Check whether Memmo Alfama in Lisbon still has rooms for the Acme offsite in March.', '', { status: 'running', projectId: 'pr_acme' }),
);
t('…in either direction', /Acme/.test(acmeBrief) && !/Hotel search Lisbon/.test(acmeBrief), acmeBrief);
t(
  'a job outside any project gets none from projects',
  !/Acme|Hotel search Lisbon/.test(log.similarJobsBlock(job('Lisbon hotels', 'Find hotels in Lisbon near Alfama for March.', '', { status: 'running' }))),
);
t('a brief with nothing similar gets nothing', log.similarJobsBlock(job('Tax forms', 'Fill in the quarterly VAT return spreadsheet.', '')) === '');

// ---- Chief's tool
const r = log.recallJobs('gmail unauthorized');
t(
  'recall_jobs returns the report in full and the date',
  r.found >= 1 && r.jobs[0].name === 'Gmail error fix' && /Signing in again/.test(r.jobs[0].report) && /^\d{4}-\d\d-\d\d$/.test(r.jobs[0].date),
  r.jobs[0],
);

// ---- limits and forgetting
state.settings.pastJobs.keep = 3;
log.rememberJob(job('One more', 'Something else entirely', 'Done.'), 'done');
t('only the newest jobs up to the limit are kept', log.readJobs().length === 3 && log.readJobs().at(-1)!.name === 'One more');
state.settings.pastJobs.keep = 2000;
const old = job('Old job', 'Ancient history', 'x');
log.rememberJob(old, 'done', Date.now() - 400 * day);
log.rememberJob(job('Fresh', 'New things', 'x'), 'done');
t('jobs older than a year are dropped', !log.readJobs().some((j) => j.name === 'Old job'));
log.rememberJob(job('Trip extra', 'Lisbon tram tips', 'x', { projectId: 'pr_trip' }), 'done');
log.forgetJobs({ projectId: 'pr_trip' });
t('a deleted project’s jobs are forgotten', !log.readJobs().some((j) => j.projectId === 'pr_trip') && log.readJobs().length > 0);
const mine = job('Forget me', 'Private stuff', 'x');
log.rememberJob(mine, 'done');
log.forgetJobs({ agentId: mine.id });
t('one job can be forgotten', !log.readJobs().some((j) => j.name === 'Forget me'));
log.forgetJobs('all');
t('“Forget all” empties the log', log.readJobs().length === 0 && fs.readFileSync(file, 'utf8') === '');
fs.writeFileSync(file, 'not json\n{"agentId":"ag_x","name":"Kept","brief":"b","report":"r","status":"done","at":1}\n');
log.reloadJobs();
t('a broken line in the file is skipped, the rest still read', log.readJobs().length === 1 && log.readJobs()[0].name === 'Kept', log.readJobs().length);

fs.rmSync(home, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
