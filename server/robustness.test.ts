// Run with: npx tsx server/robustness.test.ts
// The saved-state guard, Chief's saved waiting line, and spawn_agent's task/project check.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-robust-test-'));
process.env.CHIEF_HOME = home;
process.env.CHIEF_MOCK = '1';
// A state file from "before the restart": one message of each kind waiting for Chief.
fs.writeFileSync(
  path.join(home, 'state.json'),
  JSON.stringify({
    pmInbox: [
      { kind: 'user', text: 'Book the hotel' },
      { kind: 'scheduled', text: 'Schedule sc_1 is due now' },
      { kind: 'bot', text: 'from a bot', bot: { id: 'bm_1' } },
      { kind: 'weird', text: 'junk' },
      null,
    ],
  }),
);

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const store = await import('./store.ts');
const { state } = store;

// ---- #2 Chief's waiting line survives a restart (bot messages and junk don't)
t('inbox: user and scheduled items reloaded', state.pmInbox.map((i) => i.kind).join() === 'user,scheduled', state.pmInbox);
state.pmInbox.push({ kind: 'bot', text: 'new bot msg', bot: { id: 'bm_2' } as any });
state.pmInbox.push({ kind: 'update', text: 'Agent finished' });
store.changed();
store.flush();
const written = JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8'));
t('inbox: saved without bot messages', written.pmInbox.map((i: any) => i.kind).join() === 'user,scheduled,update', written.pmInbox);
state.pmInbox.length = 0;

// ---- #3 an unreadable or broken state file is never overwritten
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-state-fixtures-'));
const missing = store.readSaved(path.join(dir, 'nope.json'));
t('state: missing file is a first run', JSON.stringify(missing) === '{"saved":{},"problem":""}', missing);

const good = path.join(dir, 'good.json');
fs.writeFileSync(good, JSON.stringify({ projects: [{ id: 'pr_1' }] }));
const ok = store.readSaved(good);
t('state: valid file loads', ok.problem === '' && (ok.saved as any).projects?.[0]?.id === 'pr_1');

const broken = path.join(dir, 'broken.json');
const brokenBytes = '{"projects": [ {"id": "pr_1"}, ';
fs.writeFileSync(broken, brokenBytes);
const bad = store.readSaved(broken);
const copies = fs.readdirSync(dir).filter((f) => f.startsWith('broken.json.broken-'));
t('state: broken file reported, start empty', /isn’t valid/.test(bad.problem) && Object.keys(bad.saved).length === 0, bad.problem);
t('state: broken file copied aside byte for byte', copies.length === 1 && fs.readFileSync(path.join(dir, copies[0]), 'utf8') === brokenBytes, copies);
t('state: original left untouched', fs.readFileSync(broken, 'utf8') === brokenBytes);

const notObject = path.join(dir, 'array.json');
fs.writeFileSync(notObject, '[1,2,3]');
t('state: JSON that isn’t an object counts as broken', /isn’t valid/.test(store.readSaved(notObject).problem));

const locked = path.join(dir, 'locked.json');
fs.writeFileSync(locked, '{"projects": []}');
fs.chmodSync(locked, 0o000);
let refused = '';
try {
  store.readSaved(locked);
} catch (e: any) {
  refused = e.message;
}
fs.chmodSync(locked, 0o600);
t('state: unreadable and uncopyable → refuses to start', /won't start/.test(refused), refused);

// ---- #4 spawn_agent: the task decides the project
const { callTool } = await import('./tools.ts');
state.projects.push({ id: 'pr_a', name: 'A', path: fs.mkdtempSync(path.join(os.tmpdir(), 'chief-pa-')) } as any, { id: 'pr_b', name: 'B', path: fs.mkdtempSync(path.join(os.tmpdir(), 'chief-pb-')) } as any);
state.tasks.push({ id: 'tk_a', projectId: 'pr_a', title: 'Task in A', status: 'todo' } as any);
const before = state.agents.length;
let msg = '';
try {
  await callTool('spawn_agent', { project_id: 'pr_b', task_id: 'tk_a', name: 'Wrong', prompt: 'x', why_model: 'test' });
} catch (e: any) {
  msg = e.message;
}
t('spawn: task from another project is refused', /belongs to project pr_a "A", not pr_b/.test(msg), msg);
t('spawn: refused → no agent, task untouched', state.agents.length === before && state.tasks.find((x) => x.id === 'tk_a')!.status === 'todo');

const out = JSON.parse(await callTool('spawn_agent', { task_id: 'tk_a', name: 'Right', prompt: 'x', why_model: 'test' }));
const a = state.agents.find((x) => x.id === out.agent_id);
t('spawn: no project given → the task’s project', a?.projectId === 'pr_a' && a.cwd === state.projects[0].path, a?.projectId);

const out2 = JSON.parse(await callTool('spawn_agent', { project_id: 'pr_a', task_id: 'tk_a', name: 'Match', prompt: 'x', why_model: 'test' }));
t('spawn: matching project and task works', state.agents.some((x) => x.id === out2.agent_id && x.projectId === 'pr_a'));
const out3 = JSON.parse(await callTool('spawn_agent', { name: 'Errand', prompt: 'x', why_model: 'test' }));
t('spawn: an errand with no project still works', state.agents.some((x) => x.id === out3.agent_id && !x.projectId));

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
