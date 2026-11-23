// Run with: npx tsx server/threads.test.ts
// A conversation with Chief for each project: each keeps its own session and history, reports go
// to their project's conversation, starting one over leaves the others alone, and creating a
// project copies the talk that led to it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-threads-test-'));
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
    await sleep(50);
  }
  return false;
};

const { state, readEvents, chatId, addEvent, archiveEvents } = await import('./store.ts');
const agents = await import('./agents.ts');
const tools = await import('./tools.ts');
const { pmPrompt } = await import('./prompts.ts');
agents.connectTools('', tools.callTool);
state.settings.pmProvider = 'mock';
state.settings.defaultWorkerProvider = 'mock';
const pm = agents.pm();
pm.provider = 'mock';
const idle = () => pm.status !== 'running' && !state.pmInbox.length;

// ---- creating a project in the main chat copies the talk into its conversation
agents.userMessage('Plan a weekend trip to Denver for two in May.');
t(
  'the message is in the main chat',
  readEvents('pm').some((e) => e.kind === 'user' && /Denver/.test(e.text ?? '')),
);
await until(() => state.projects.length === 1 && idle());
const denver = state.projects[0];
const dv = readEvents(chatId(denver.id));
t(
  'the project has its own conversation with the message that led to it',
  dv.some((e) => e.kind === 'user' && e.imported && /Denver/.test(e.text ?? '')),
  dv.map((e) => e.kind),
);
t(
  '… and Chief’s reply from that turn',
  dv.some((e) => e.kind === 'text' && e.imported),
);
t(
  'the main chat points to it',
  readEvents('pm').some((e) => e.kind === 'notice' && e.thread === denver.id && /own conversation/.test(e.text ?? '')),
);

// ---- worker reports go to their project's conversation
await until(() => state.agents.filter((a) => a.role === 'worker' && a.projectId === denver.id).every((a) => a.status !== 'running' && a.status !== 'queued') && idle(), 60_000);
const reports = readEvents(chatId(denver.id)).filter((e) => e.kind === 'notice' && /finished|failed/.test(e.text ?? ''));
t(
  'agent reports land in the project’s conversation',
  reports.length >= 1,
  reports.map((e) => e.text),
);
t(
  'the main chat gets a one-line notice that opens it',
  readEvents('pm').some((e) => e.kind === 'notice' && e.thread === denver.id && e.text?.startsWith(denver.name)),
);
t(
  'Chief answered the reports in the project’s conversation',
  readEvents(chatId(denver.id)).some((e) => e.kind === 'text' && !e.imported),
);
{
  const { gist } = await import('./mainLine.ts');
  const replies = readEvents(chatId(denver.id)).filter((e) => e.kind === 'text' && !e.imported);
  const lines = readEvents('pm').filter((e) => e.kind === 'notice' && e.thread === denver.id && !/own conversation/.test(e.text ?? ''));
  t(
    'the lines are marked as results (drawn as cards)',
    lines.every((l) => l.result),
  );
  t('one main-chat line per Chief reply to reports, not one per agent', lines.length >= 1 && lines.length <= replies.length, { lines: lines.length, replies: replies.length, agents: reports.length });
  t(
    '… and each line is the gist of Chief’s reply there',
    lines.every((l) => replies.some((r) => l.text === `${denver.name}: ${gist(r.text ?? '')}`)),
    lines.map((l) => l.text),
  );
}

// ---- each conversation keeps its own session
await until(idle);
state.pmActiveThread = 'main';
pm.sessionId = 'main-session';
pm.sessionLive = true;
state.pmThreads[denver.id] = { ...state.pmThreads[denver.id], sessionId: 'denver-session', sessionLive: true, provider: 'mock' };
agents.userMessage('What is the latest on Denver?', undefined, denver.id);
await until(() => state.pmActiveThread === denver.id);
t('a message in the project’s conversation runs on its session', pm.sessionId === 'denver-session', pm.sessionId);
t('the main chat’s session is kept aside', state.pmThreads.main?.sessionId === 'main-session', state.pmThreads.main);
t(
  'the message shows only in the project’s conversation',
  readEvents(chatId(denver.id)).some((e) => e.kind === 'user' && /latest on Denver/.test(e.text ?? '')) && !readEvents('pm').some((e) => /latest on Denver/.test(e.text ?? '')),
);
await until(idle);
agents.userMessage('Anything else today?');
await until(() => state.pmActiveThread === 'main');
t('back in the main chat, its own session returns', pm.sessionId === 'main-session' && state.pmThreads[denver.id]?.sessionId === 'denver-session', [
  pm.sessionId,
  state.pmThreads[denver.id]?.sessionId,
]);
await until(idle);

// ---- the turn is told which project it's about
const prompt = pmPrompt(state, ['hi'], [], [], [], denver.id);
t('a project turn gets a <this_conversation> block about that project', prompt.includes('<this_conversation>') && prompt.includes(denver.name));
t('a main-chat turn doesn’t', !pmPrompt(state, ['hi'], []).includes('<this_conversation>'));

// ---- tools default to the project of the conversation
state.pmActiveThread = denver.id;
const made = JSON.parse(await tools.callTool('create_tasks', { tasks: [{ title: 'Book dinner' }] }));
t('create_tasks without project_id adds to the conversation’s project', state.tasks.find((x) => x.id === made.tasks?.[0]?.id)?.projectId === denver.id, made);
const sp = JSON.parse(await tools.callTool('spawn_agent', { name: 'Dinner finder', prompt: 'Find a dinner spot', why_model: 'test', provider: 'mock' }));
t('spawn_agent without project_id works in the conversation’s project', state.agents.find((a) => a.id === sp.agent_id)?.projectId === denver.id, sp);
state.pmActiveThread = 'main';
let threw = '';
try {
  await tools.callTool('create_tasks', { tasks: [{ title: 'x' }] });
} catch (e: any) {
  threw = e.message;
}
t('in the main chat create_tasks still needs a project', /project/.test(threw) || /error/i.test(threw), threw);
await until(() => state.agents.every((a) => a.role !== 'worker' || (a.status !== 'running' && a.status !== 'queued')) && idle(), 60_000);

// ---- one turn at a time; queued messages keep their conversations
agents.userMessage('First, in main.');
agents.userMessage('Second, about Denver.', undefined, denver.id);
agents.userMessage('Third, in main again.');
await until(idle, 60_000);
const mainUsers = readEvents('pm')
  .filter((e) => e.kind === 'user')
  .map((e) => e.text);
const dvUsers = readEvents(chatId(denver.id))
  .filter((e) => e.kind === 'user' && !e.imported)
  .map((e) => e.text);
t(
  'messages stay in the conversation they were typed in',
  mainUsers.includes('First, in main.') && mainUsers.includes('Third, in main again.') && dvUsers.includes('Second, about Denver.') && !mainUsers.includes('Second, about Denver.'),
);

// ---- starting one conversation over leaves the others alone
const dvBefore = readEvents(chatId(denver.id)).length;
agents.resetPM('main');
t('starting the main chat over empties it', readEvents('pm').length === 0);
t('… and leaves the project’s conversation intact', readEvents(chatId(denver.id)).length === dvBefore && dvBefore > 0);
addEvent('pm', { kind: 'user', text: 'kept' });
agents.resetPM(denver.id);
t('starting a project’s conversation over empties only it', readEvents(chatId(denver.id)).length === 0 && readEvents('pm').length === 1);
t('… and forgets its session', !state.pmThreads[denver.id]?.sessionId && (state.pmActiveThread !== denver.id || !pm.sessionId));

// ---- a project's session made on another provider (Chief moved between Claude and Codex meanwhile)
await until(idle);
state.pmActiveThread = 'main';
pm.sessionId = 'main-mock';
pm.sessionLive = true;
const recent = Date.now() - 60_000;
state.pmThreads[denver.id] = { sessionId: 'dv-codex', sessionLive: true, provider: 'codex', savedSessions: { mock: { id: 'dv-mock-earlier', live: true, at: recent } } };
agents.userMessage('Quick check on Denver.', undefined, denver.id);
await until(() => state.pmActiveThread === denver.id);
t('it picks up its earlier session on the provider Chief is on now', pm.sessionId === 'dv-mock-earlier', pm.sessionId);
t('… and keeps the other provider’s session for later', pm.savedSessions?.codex?.id === 'dv-codex', pm.savedSessions);
await until(idle);
agents.userMessage('Back to main.');
// Wait for Chief's answer in the main chat. Reports from agents the demo Chief started may move it
// to other conversations meanwhile, so read each conversation's session wherever Chief is now.
await until(() => readEvents('pm').some((e) => e.kind === 'text' && readEvents('pm').findIndex((u) => u.text === 'Back to main.') < readEvents('pm').indexOf(e)) && idle());
const sessionOf = (th: string) =>
  (state.pmActiveThread || 'main') === th
    ? { sessionId: pm.sessionId, savedSessions: pm.savedSessions }
    : { sessionId: state.pmThreads[th]?.sessionId, savedSessions: state.pmThreads[th]?.savedSessions };
t('leaving it saves both sessions with the conversation', sessionOf(denver.id).sessionId === 'dv-mock-earlier' && sessionOf(denver.id).savedSessions?.codex?.id === 'dv-codex', sessionOf(denver.id));
t('… and the main chat keeps its own session', sessionOf('main').sessionId === 'main-mock', sessionOf('main'));
// A session on the other provider that's too old to pick up: a fresh one, told the recent chat.
state.pmThreads[denver.id] = { sessionId: 'dv-codex', sessionLive: true, provider: 'codex', savedSessions: { mock: { id: 'dv-mock-stale', live: true, at: Date.now() - 2 * 86_400_000 } } };
agents.userMessage('And now?', undefined, denver.id);
await until(() => state.pmActiveThread === denver.id);
t('a session over a day old isn’t picked up', pm.sessionId !== 'dv-mock-stale' && !pm.sessionLive, [pm.sessionId, pm.sessionLive]);
const handed = readEvents(chatId(denver.id)).some((e) => e.kind === 'notice' && /back on|continues on/i.test(e.text ?? ''));
await until(idle);
t(
  '… and the turn went ahead in the project’s conversation',
  readEvents(chatId(denver.id)).some((e) => e.kind === 'user' && e.text === 'And now?'),
  handed,
);

// ---- reminders for a project show in its conversation and in the main chat
const { fire } = await import('./schedules.ts');
const now0 = Date.now();
fire(
  {
    id: 'sc_t',
    projectId: denver.id,
    title: 'Book the rental car',
    kind: 'reminder',
    text: 'Book the rental car',
    startAt: now0,
    nextRun: now0,
    status: 'active',
    runs: 0,
    origin: 'user',
    createdAt: now0,
    updatedAt: now0,
  },
  now0,
);
t(
  'a project reminder shows in the project’s conversation',
  readEvents(chatId(denver.id)).some((e) => e.kind === 'reminder' && /rental car/.test(e.text ?? '')),
);
t(
  '… and in the main chat, marked with the project',
  readEvents('pm').some((e) => e.kind === 'reminder' && e.thread === denver.id && /rental car/.test(e.text ?? '')),
);
fire({ id: 'sc_u', title: 'Call the bank', kind: 'reminder', text: 'Call the bank', startAt: now0, nextRun: now0, status: 'active', runs: 0, origin: 'user', createdAt: now0, updatedAt: now0 }, now0);
t(
  'a reminder without a project shows only in the main chat',
  readEvents('pm').some((e) => e.kind === 'reminder' && !e.thread && /bank/.test(e.text ?? '')) && !readEvents(chatId(denver.id)).some((e) => /bank/.test(e.text ?? '')),
);

// ---- removing a project removes its conversation
await until(idle);
state.pmThreads[denver.id] = { ...state.pmThreads[denver.id], sessionId: 'dv-x' };
state.pmInbox.push({ kind: 'update', text: 'late report', thread: denver.id });
agents.forgetThread(denver.id);
await sleep(200);
t('its history, session and waiting messages are gone', readEvents(chatId(denver.id)).length === 0 && !state.pmThreads[denver.id] && !state.pmInbox.some((i) => i.thread === denver.id));
t(
  '… the main chat is untouched',
  readEvents('pm').some((e) => /bank/.test(e.text ?? '')),
);
state.pmActiveThread = denver.id;
agents.forgetThread(denver.id);
t('… and if Chief was in it, it’s back in the main chat', state.pmActiveThread === 'main');

// ---- a message to a project that's gone
threw = '';
try {
  agents.userMessage('hello', undefined, 'pr_gone');
} catch (e: any) {
  threw = e.message;
}
t('a message to a removed project’s conversation is refused', /gone/.test(threw), threw);

// ---- backfill: older talk about a project comes back into its conversation
const { backfillThreads } = agents;
const pid = 'pr_vegas';
state.projects.push({ id: pid, name: 'Las Vegas trip', description: 'Concert trip', status: 'active', path: process.env.CHIEF_HOME!, notes: '', createdAt: Date.now(), updatedAt: Date.now() });
const base = Date.now() - 3_600_000;
addEvent('pm', { kind: 'user', text: 'Plan our Vegas concert trip', ts: base });
addEvent('pm', { kind: 'tool', toolName: 'mcp__chief__create_project', toolId: 'x1', input: { name: 'Las Vegas trip' }, ts: base + 1 });
addEvent('pm', { kind: 'tool_result', toolId: 'x1', text: JSON.stringify({ id: pid }), ts: base + 2 });
addEvent('pm', { kind: 'text', text: 'Set up the Vegas trip with flights and hotel research.', ts: base + 3 });
addEvent('pm', { kind: 'result', text: 'Finished', ts: base + 4 });
addEvent('pm', { kind: 'user', text: 'Unrelated: remind me to call mom', ts: base + 10 });
addEvent('pm', { kind: 'text', text: 'Reminder set.', ts: base + 11 });
addEvent('pm', { kind: 'result', text: 'Finished', ts: base + 12 });
addEvent('pm', { kind: 'user', text: 'Any news on flights?', ts: base + 20 });
addEvent('pm', { kind: 'tool', toolName: 'mcp__chief__get_agent', toolId: 'x2', input: { project_id: pid }, ts: base + 21 });
addEvent('pm', { kind: 'text', text: 'Flights: Delta nonstop is best.', ts: base + 22 });
addEvent('pm', { kind: 'result', text: 'Finished', ts: base + 23 });
await sleep(300); // event lines are appended asynchronously
archiveEvents('pm');
const n = backfillThreads();
const vg = readEvents(chatId(pid));
t(
  'backfill copies the turns that touched the project, from the archive',
  vg.some((e) => /Vegas concert/.test(e.text ?? '')) && vg.some((e) => /Delta nonstop/.test(e.text ?? '')),
  vg.map((e) => e.text),
);
t('… but not unrelated turns', !vg.some((e) => /call mom|Reminder set/.test(e.text ?? '')));
t('… marked as imported, in their original order and times', vg.every((e) => e.imported) && vg[0].ts === base);
t('… and running it again adds nothing', backfillThreads() === 0 && readEvents(chatId(pid)).length === vg.length, n);

// ---- a report goes back to the conversation the agent was started from
{
  const vegas = state.projects[0];
  const was = state.pmActiveThread;
  state.pmActiveThread = 'main';
  const errand = agents.createWorker({ projectId: vegas.id, name: 'Errand', prompt: 'look something up' });
  t('started in the main chat, filed under a project: report comes to the main chat', errand.askedIn === 'main' && agents.reportThread(errand) === undefined, agents.reportThread(errand));
  state.pmActiveThread = vegas.id;
  const own = agents.createWorker({ projectId: vegas.id, name: 'Own', prompt: 'project work' });
  t('started in the project’s conversation: report goes there', agents.reportThread(own) === vegas.id);
  t('an agent from before this change still reports to its project', agents.reportThread({ ...own, askedIn: undefined }) === vegas.id);
  t('started in a project since deleted: its own project', agents.reportThread({ ...own, askedIn: 'pr_gone' }) === vegas.id);
  for (const a of [errand, own]) agents.stopAgent?.(a.id);
  state.agents = state.agents.filter((a) => a !== errand && a !== own);
  state.pmActiveThread = was;
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
