// Run with: npx tsx server/watches.test.ts
// Watches: read a source on a timer, use a model only when it changed, report only new matches.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-watches-test-'));
process.env.CHIEF_MOCK = '1';
let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${JSON.stringify(got)}`);
};

const { state, readEvents } = await import('./store.ts');
const hub = await import('./connectorHub.ts');
const oneShot = await import('./oneShot.ts');
const w = await import('./watches.ts');

// Gmail reachable by Chief (a ChatGPT app), Calendar only through Claude.
hub._setSources({
  codex: [
    {
      name: 'codex_apps',
      tools: [
        { name: 'gmail.search_emails', annotations: { readOnlyHint: true } },
        { name: 'gmail.send_email', annotations: { readOnlyHint: false } },
      ],
    },
  ],
  claude: { servers: ['claude_ai_Google_Calendar'], tools: ['mcp__claude_ai_Google_Calendar__list_events'] },
});
hub.setPref('gmail', { mode: 'read' });
hub.setPref('google_calendar', { mode: 'read' });

// Stand-ins: the inbox Chief reads, and the models.
let inbox = 'id=1 from=alex@example.com subject=Lunch?';
const reads: unknown[] = [];
w.sources.connector = async (s) => {
  reads.push(s.args);
  if (inbox === 'FAIL') throw new Error('Codex isn’t answering');
  return inbox;
};
w.sources.page = async (s) => `page ${s.url}`;
const ready = { installed: true, loggedIn: true, version: '', detail: '', models: ['qwen'] };
state.health = { claude: { ...ready }, codex: { ...ready }, local: { ...ready } } as any;
const asked: string[] = [];
let answer: any = { match: false };
let localDown = false;
oneShot.models.local = async (prompt) => {
  asked.push('local');
  if (localDown) throw new Error('LM Studio answered HTTP 500');
  return JSON.stringify(answer) + (prompt.includes('CONDITION: an invoice from a client') ? '' : ' wrong condition');
};
oneShot.models.claude = async () => {
  asked.push('claude');
  return JSON.stringify(answer);
};
oneShot.models.codex = async () => {
  asked.push('codex');
  return JSON.stringify(answer);
};
const chat = () =>
  readEvents('pm')
    .filter((e) => e.kind === 'reminder')
    .map((e) => e.text ?? '');

// ---- making a watch
const gmail = { kind: 'connector' as const, connector: 'gmail', tool: 'search_emails', args: { query: 'invoice newer_than:2d' } };
let err = '';
try {
  await w.createWatch({ title: 'Send', condition: 'x', source: { ...gmail, tool: 'send_email' } });
} catch (e: any) {
  err = e.message;
}
t('a tool that changes things can’t be watched', /only use tools that read/.test(err), err);
err = '';
try {
  await w.createWatch({ title: 'Cal', condition: 'x', source: { kind: 'connector', connector: 'google_calendar', tool: 'list_events', args: {} } });
} catch (e: any) {
  err = e.message;
}
t('a Claude-only connector (Calendar) can’t be watched yet', /only connected through your Claude account/.test(err), err);
err = '';
try {
  await w.createWatch({ title: 'Too often', condition: 'x', source: gmail, everyMin: 5 });
} catch (e: any) {
  err = e.message;
}
t('checking more often than every 15 minutes is refused', /15 minutes/.test(err), err);

const { watch } = await w.createWatch({ title: 'Client invoices', condition: 'an invoice from a client', source: gmail });
t(
  'a watch reads its source once when made, with the fixed arguments',
  reads.length === 1 && JSON.stringify(reads[0]) === '{"query":"invoice newer_than:2d"}' && watch.lastResult === 'Started watching',
);
t('it checks every hour by default and tells Chief on a match', watch.everyMin === 60 && watch.action === 'tell' && watch.nextCheck > Date.now() + 59 * 60_000);

// ---- checking
let r = await w.checkWatch(watch);
t('unchanged: no model is asked', r === 'Nothing new' && asked.length === 0, { r, asked });

inbox += '\nid=2 from=newsletter@example.com subject=Weekly news';
answer = { match: false };
r = await w.checkWatch(watch);
t('changed but nothing matches: the local model is asked once, nothing is reported', r === 'Changed, nothing for you' && asked.join() === 'local' && chat().length === 0, { r, asked });

inbox += '\nid=3 from=sam@client.example subject=Invoice 42 for $1,200';
answer = { match: true, summary: 'Sam at Client sent invoice 42 for $1,200.', key: 'id=3' };
asked.length = 0;
r = await w.checkWatch(watch);
t('a new match is reported once in the chat', r === 'Found something' && chat().length === 1 && /Invoice 42|invoice 42/.test(chat()[0]), chat());
t('…and kept on the watch', watch.hits.length === 1 && watch.seenKeys.includes('id=3'));
const woke = (title: string) => readEvents('pm').some((e) => e.kind === 'notice' && e.text === `Watch: ${title}`);
t('…and Chief is woken to suggest a next step', woke('Client invoices'));

inbox += '\nid=4 from=alex@example.com subject=Re: Lunch?';
r = await w.checkWatch(watch);
t('the same item isn’t reported twice', r === 'Changed, nothing for you' && chat().length === 1, { r });

// ---- notify-only and the cheapest model
const quiet = (await w.createWatch({ title: 'Quiet', condition: 'an invoice from a client', source: { ...gmail, args: { query: 'b' } }, action: 'notify' })).watch;
inbox += '\nid=5 from=jo@client.example subject=Invoice 43';
answer = { match: true, summary: 'Jo sent invoice 43.', key: 'id=5' };
localDown = true;
asked.length = 0;
r = await w.checkWatch(quiet);
t('when the local model fails, Claude is asked next', r === 'Found something' && asked.join() === 'local,claude', asked);
t('a notify-only watch doesn’t wake Chief', !woke('Quiet'));

// ---- the daily limit on Claude and Codex
quiet.paidChecks = w.PAID_PER_DAY;
inbox += '\nid=6 more';
asked.length = 0;
r = await w.checkWatch(quiet);
t('over the daily limit, Claude and Codex aren’t asked; the change waits', /waiting until tomorrow/.test(r) && asked.join() === 'local', { r, asked });
localDown = false;
answer = { match: false };
r = await w.checkWatch(quiet);
t('…and is looked at again when a model can', r === 'Changed, nothing for you');

// ---- problems
inbox = 'FAIL';
for (let i = 0; i < 3; i++) r = await w.checkWatch(watch);
t(
  'three failed reads in a row pause the watch and say why',
  watch.status === 'paused' && /Codex isn’t answering/.test(watch.lastProblem ?? '') && chat().some((c) => /Stopped watching/.test(c)),
  watch,
);
w.updateWatch(watch, { status: 'active' });
t('resuming clears the problem', watch.status === 'active' && !watch.lastProblem && watch.failures === 0);
hub.setPref('gmail', { mode: 'off' });
inbox = 'id=9 back';
r = await w.checkWatch(watch);
t('a connector switched off since is caught on the next run', r === 'Couldn’t check' && /isn’t switched on/.test(watch.lastProblem ?? ''), watch.lastProblem);
hub.setPref('gmail', { mode: 'read' });

// ---- pages
err = '';
try {
  await w.createWatch({ title: 'Bad', condition: 'x', source: { kind: 'page', url: 'file:///etc/hosts' } });
} catch (e: any) {
  err = e.message;
}
t('a page must be a web address', /http/.test(err), err);
const { fetchUrl } = await import('./web.ts');
err = '';
try {
  await fetchUrl('http://127.0.0.1:4477/api/state');
} catch (e: any) {
  err = e.message;
}
t('pages are read by the reader that refuses private addresses', /private or local/.test(err), err);

// ---- the timer, and deleting
const page = (await w.createWatch({ title: 'Price', condition: 'under $300', source: { kind: 'page', url: 'https://shop.example/item' }, everyMin: 15 })).watch;
page.nextCheck = Date.now() - 3 * 3_600_000; // missed while the Mac slept
const checks = page.checks;
await w.checkWatch(page);
t('a watch missed while asleep is checked once, then waits a full interval', page.checks === checks + 1 && page.nextCheck > Date.now() + 14 * 60_000);
w.deleteWatch(page.id);
t('deleting removes it', !state.watches.some((x) => x.id === page.id));
t('describing a watch names its source plainly', w.describeWatch(watch).source === 'Gmail (search_emails)' && w.describeWatch(watch).checks === 'every hour', w.describeWatch(watch));

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
