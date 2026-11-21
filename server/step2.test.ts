// Run with: npx tsx server/step2.test.ts
// Step 2 of the architecture gaps: the nightly memory review (with its fallback), resuming agents
// after a restart, and quiet hours.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-step2-test-'));
process.env.CHIEF_MOCK = '1';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const { state, addEvent, bus } = await import('./store.ts');
const mr = await import('./memoryReview.ts');

// ---- reading a model's answer
t('JSON inside <think> and fences is found', mr.parseJson('<think>hmm {no}</think>```json\n{"add":[]}\n```').add.length === 0);
let threw = '';
try {
  mr.parseJson('I have no suggestions.');
} catch (e: any) {
  threw = e.message;
}
t('no JSON is an error (so the next model is tried)', /no JSON/.test(threw));

// ---- proposals are checked
state.memory = ['Prefers aisle seats on flights.', 'Has Hilton Diamond status through 2027.', 'Prefers aisle seats.'];
const props = mr.toProposals(
  {
    add: [
      { text: 'Alex is the user’s wife.', why: 'mentioned the trip is for two with Alex' },
      { text: 'Prefers aisle seats on flights.', why: 'already there' },
      { text: 'Card 4111 1111 1111 1111 for hotels', why: 'secret' },
      { text: 'x', why: 'too short' },
    ],
    update: [
      { n: 2, text: 'Has Hilton Diamond status through 2027 and over 110,000 points.', why: 'points mentioned' },
      { n: 9, text: 'no such memory', why: '' },
    ],
    remove: [{ n: 3, why: 'duplicate of 1' }],
  },
  state.memory,
  'local',
);
t(
  'good suggestions are kept',
  props.map((p) => p.kind).join() === 'add,update,remove',
  props.map((p) => `${p.kind}:${p.text ?? p.old}`),
);
t('duplicates, secrets, too-short and unknown numbers are dropped', !props.some((p) => /aisle seats on flights|4111|^x$|no such/.test(p.text ?? '')));

const twice = mr.toProposals(
  { add: [{ text: 'User prefers window seats on flights.', why: 'said so' }], update: [{ n: 1, text: 'Prefers window seats on flights.', why: 'changed' }] },
  state.memory,
  'local',
);
t(
  'a new memory that repeats a proposed update is dropped',
  twice.length === 1 && twice[0].kind === 'update',
  twice.map((p) => p.kind),
);

// ---- keeping and skipping
state.memoryProposals = props;
mr.decideProposal(props[0].id, true);
t('keep an add', state.memory.includes('Alex is the user’s wife.'));
mr.decideProposal(props[1].id, true);
t('keep an update (changes that memory in place)', state.memory[1] === 'Has Hilton Diamond status through 2027 and over 110,000 points.');
mr.decideProposal(props[2].id, false);
t('skip a removal (memory unchanged)', state.memory.includes('Prefers aisle seats.') && state.memoryProposals.length === 0);

// ---- running it: local first, then the fallback
addEvent('pm', { kind: 'user', text: 'Book it for me and my wife Alex. I never take red-eye flights.' });
addEvent('pm', { kind: 'text', text: 'Noted, no red-eyes.' });
addEvent('pm', { kind: 'user', text: 'from a bot', from: 'grok' } as any);
const chat = mr.chatSince(Date.now() - 60_000).text;
t('the review reads the user and Chief, not bots', /red-eye/.test(chat) && /Chief: Noted/.test(chat) && !/from a bot/.test(chat));
const ready = { installed: true, loggedIn: true, version: '', detail: '', models: ['qwen'] };
state.health = { claude: { ...ready }, codex: { ...ready }, local: { ...ready } } as any;
const calls: string[] = [];
mr.models.local = async () => {
  calls.push('local');
  throw new Error('LM Studio answered HTTP 500');
};
mr.models.claude = async (prompt: string) => {
  calls.push('claude');
  return JSON.stringify({ add: [{ text: 'Never takes red-eye flights.', why: prompt.includes('red-eye') ? 'said so today' : '' }], update: [], remove: [] });
};
mr.models.codex = async () => {
  calls.push('codex');
  return '{}';
};
await sleep(5);
let run = await mr.runMemoryReview();
t('local is tried first; when it fails, Claude does it', calls.join() === 'local,claude' && run.by === 'claude' && run.proposals === 1, { calls, run });
t('… and the run says why local was skipped', /local: LM Studio answered HTTP 500/.test(run.skipped?.join() ?? ''), run.skipped);
t('the suggestion waits for Keep or Skip', state.memoryProposals.some((p) => p.text === 'Never takes red-eye flights.' && p.by === 'claude') && !state.memory.includes('Never takes red-eye flights.'));

await sleep(5);
addEvent('pm', { kind: 'user', text: 'Also I prefer window seats now, not aisle.' });
await sleep(5);
calls.length = 0;
state.settings.paused = { local: true, claude: true };
run = await mr.runMemoryReview();
t('paused models are skipped without being called', calls.join() === 'codex' && run.by === 'codex' && /local: paused/.test(run.skipped!.join()) && /claude: paused/.test(run.skipped!.join()), {
  calls,
  run,
});
state.settings.paused = {};
calls.length = 0;
mr.models.local = async () => {
  calls.push('local');
  return '<think>…</think>{"add":[],"update":[{"n":1,"text":"Prefers window seats on flights.","why":"changed today"}],"remove":[]}';
};
await sleep(5);
addEvent('pm', { kind: 'user', text: 'Window seats from now on.' });
await sleep(5);
run = await mr.runMemoryReview();
t('when local works, nothing else is called', calls.join() === 'local' && run.by === 'local' && run.proposals === 1, { calls, run });
await sleep(5);
run = await mr.runMemoryReview();
t('nothing new since the last review: no model is called', /No new conversation since the last review$/.test(run.error ?? '') && calls.join() === 'local');
calls.length = 0;
run = await mr.runMemoryReview(Date.now(), 7);
t('"look back 7 days" rereads the week', run.by === 'local' && calls.join() === 'local', run);

// Quiet in check-ins.
const { review } = await import('./checkins.ts');
const found = review(Date.now());
t(
  'check-ins mention waiting suggestions',
  found.some((g) => g.section === 'Memory suggestions waiting'),
);

// ---- resuming agents after a restart
const agents = await import('./agents.ts');
state.projects.push({ id: 'pr_r', name: 'R', description: '', status: 'active', path: fs.mkdtempSync(path.join(os.tmpdir(), 'chief-r-')), notes: '', createdAt: Date.now(), updatedAt: Date.now() });
const mk = (id: string, extra: any) => {
  const a: any = {
    id,
    role: 'worker',
    name: id,
    projectId: 'pr_r',
    provider: 'mock',
    status: 'stopped',
    cwd: state.projects.at(-1)!.path,
    prompt: 'do a thing',
    activity: '',
    result: '',
    error: 'Interrupted when Chief restarted.',
    todos: [],
    subagents: [],
    costUsd: 0,
    tokensIn: 0,
    tokensOut: 0,
    turns: 0,
    toolCalls: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...extra,
  };
  state.agents.push(a);
  return a;
};
const recent = mk('ag_recent', { interruptedAt: Date.now() - 600_000 });
const old = mk('ag_old', { interruptedAt: Date.now() - 8 * 3_600_000 });
const again = mk('ag_again', { interruptedAt: Date.now() - 60_000, autoResumed: true });
const resumed = agents.resumeInterrupted();
t('a recently interrupted agent is resumed', resumed.includes('ag_recent') && ['running', 'queued', 'done'].includes(recent.status), { resumed, status: recent.status });
t('one interrupted 8 hours ago is not', !resumed.includes('ag_old') && old.status === 'stopped');
t('one already resumed once is not resumed again', !resumed.includes('ag_again') && again.status === 'stopped');
t('flags are cleared, so the next restart decides again', !recent.interruptedAt && !old.interruptedAt);
state.settings.resumeAfterRestart = false;
const off = mk('ag_off', { interruptedAt: Date.now() - 60_000 });
t('with the setting off, nothing is resumed', agents.resumeInterrupted().length === 0 && off.status === 'stopped');
state.settings.resumeAfterRestart = true;

// ---- quiet hours
const notifyMod = await import('./notify.ts');
const at = (h: number, m = 0) => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d;
};
state.settings.quietHours = { on: true, from: '22:00', to: '07:00', approvals: 'through' };
t('quiet hours run past midnight', notifyMod.inQuietHours(at(23)) && notifyMod.inQuietHours(at(3)) && !notifyMod.inQuietHours(at(7)) && !notifyMod.inQuietHours(at(12)));
state.settings.quietHours = { on: true, from: '09:00', to: '17:00', approvals: 'through' };
t('… and within a day', notifyMod.inQuietHours(at(10)) && !notifyMod.inQuietHours(at(18)));
// Make "now" quiet: a window around the current time.
const pad = (n: number) => String(n).padStart(2, '0');
const nowD = new Date();
const from = new Date(nowD.getTime() - 3_600_000);
const to = new Date(nowD.getTime() + 3_600_000);
state.settings.quietHours = { on: true, from: `${pad(from.getHours())}:${pad(from.getMinutes())}`, to: `${pad(to.getHours())}:${pad(to.getMinutes())}`, approvals: 'through' };
const sent: string[] = [];
bus.on('notify', (n: any) => sent.push(n.title));
state.quietHeld = [];
notifyMod.notify({ title: 'Researcher finished', body: 'done', reason: 'update' });
notifyMod.notify({ title: 'Reminder: call mom', body: 'call', reason: 'reminder' });
notifyMod.notify({ title: 'Chief needs your OK', body: 'push', reason: 'approval' });
t('during quiet hours an update is held', state.quietHeld.length === 1 && !sent.includes('Researcher finished'));
t('… a reminder still goes off', sent.includes('Reminder: call mom'));
t('… an approval comes through when allowed', sent.includes('Chief needs your OK'));
state.settings.quietHours.approvals = 'hold';
notifyMod.notify({ title: 'Chief needs your OK', body: 'deploy', reason: 'approval' });
t('… or is held when set to wait', state.quietHeld.length === 2);
notifyMod.flushQuiet(new Date(to.getTime() + 60_000));
await sleep(10);
t('when quiet hours end, one summary goes out', sent.some((s) => /While quiet hours were on: 2 updates/.test(s)) && state.quietHeld.length === 0, sent);

// ---- "New conversation" keeps the old chat, and the review still reads it
const { archiveEvents, readArchivedEvents } = await import('./store.ts');
addEvent('pm', { kind: 'user', text: 'My home airport is SFO.' });
await sleep(20);
archiveEvents('pm');
t(
  'the old conversation is archived, not deleted',
  readArchivedEvents('pm').some((e) => e.text === 'My home airport is SFO.'),
);
t('… and the review still reads it', mr.chatSince(Date.now() - 60_000).text.includes('My home airport is SFO.'));

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
