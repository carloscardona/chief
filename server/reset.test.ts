// Run with: npm test
// Resetting Chief (reset.ts): everything it did and learned goes to the Trash; "keep" keeps the
// keys and settings, "all" removes those too. Nothing happens without typing "reset" and a yes on
// the Mac's screen, and the old folder is moved, never deleted, so a mistake can be undone.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-reset-test-'));
const home = path.join(root, '.chief');
const backups = path.join(root, '.chief-backups');
const trash = path.join(root, 'Trash');
const project = path.join(root, 'my-project');
const fill = () => {
  for (const d of ['playbooks', 'skills', 'events', 'workspaces/_outputs']) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.writeFileSync(path.join(home, 'playbooks', 'price-check.md'), '# Price check\n');
  fs.writeFileSync(path.join(home, 'events', 'pm.jsonl'), '{"text":"hello"}\n');
  fs.writeFileSync(path.join(home, 'workspaces', '_outputs', 'cartoon.png'), 'png');
  fs.writeFileSync(path.join(home, 'jobs.jsonl'), '{}\n');
  fs.writeFileSync(path.join(home, 'openrouter.json'), '{"key":"tok"}', { mode: 0o600 });
  fs.writeFileSync(path.join(home, 'n8n.json'), '{"instances":[]}', { mode: 0o600 });
};
fs.mkdirSync(home, { recursive: true });
fill();
for (const d of [backups, project]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(backups, 'state-1.json'), '{}');
fs.writeFileSync(path.join(project, 'NOTEBOOK.md'), 'mine\n');
Object.assign(process.env, { CHIEF_HOME: home, CHIEF_BACKUPS: backups, CHIEF_TRASH: trash, CHIEF_MAC_APP: '1', CHIEF_CONFIRM: 'no' });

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

const { state, flush } = await import('./store.ts');
const r = await import('./reset.ts');
let restarts = 0;
r.after.restart = () => void restarts++;
state.memory = ['Prefers short answers'];
state.goals.push({ id: 'gl_1', title: 'Run a marathon' } as any);
state.settings.autonomy = 'edits';
state.settings.maxConcurrentAgents = 2;
state.settings.setupDoneAt = 123;
flush();

// ---- what each choice does
const of = (m: any, re: RegExp) => r.resetPlan(m).find((i) => re.test(i.what));
t(
  'both: chats, goals, memory and the rest go',
  ['keep', 'all'].every((m) => of(m, /Chats, projects, tasks, goals, memory/)?.action === 'remove'),
);
t(
  'both: the files in Chief’s workspaces go, with their size',
  ['keep', 'all'].every((m) => of(m, /workspaces/)?.action === 'remove' && (of(m, /workspaces/)?.bytes ?? 0) > 0),
);
t('keep: keys and settings stay', of('keep', /Keys .*settings/)?.action === 'keep');
t('all: keys and settings go', of('all', /Keys .*settings/)?.action === 'remove');
t(
  'both: backups and project folders stay',
  ['keep', 'all'].every((m) => of(m, /backups/)?.action === 'keep' && of(m, /Project folders/)?.action === 'keep'),
);

// ---- asking first
t('an unknown choice is refused', await throws(() => r.resetChief('everything' as any, 'reset'), /keep or all/));
t('it needs "reset" typed, for both choices', (await throws(() => r.resetChief('keep', ''), /Type reset/)) && (await throws(() => r.resetChief('all', 'remove'), /Type reset/)));
t('nothing happens without a yes on the Mac’s screen', (await throws(() => r.resetChief('keep', 'reset'), /yes on the Mac/)) && fs.existsSync(path.join(home, 'playbooks')) && !restarts);

// ---- keep
process.env.CHIEF_CONFIRM = 'yes';
const k = await r.resetChief('keep', ' Reset ');
const inTrash = () => fs.readdirSync(trash).filter((n) => n.startsWith('chief before reset'));
t('keep: the old folder is in the Trash, whole', inTrash().length === 1 && fs.existsSync(path.join(trash, inTrash()[0], 'playbooks', 'price-check.md')), k);
t('…and nothing Chief did or learned is left', !['playbooks', 'events', 'workspaces', 'jobs.jsonl'].some((n) => fs.existsSync(path.join(home, n))), fs.readdirSync(home));
t(
  '…the keys stay, still private',
  fs.readFileSync(path.join(home, 'openrouter.json'), 'utf8') === '{"key":"tok"}' &&
    (fs.statSync(path.join(home, 'openrouter.json')).mode & 0o777) === 0o600 &&
    fs.existsSync(path.join(home, 'n8n.json')),
);
const saved = JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8'));
t('…so do the settings, and setup isn’t shown again', saved.settings?.autonomy === 'edits' && saved.settings?.maxConcurrentAgents === 2 && saved.settings?.setupDoneAt === 123);
t('…but no goals, memory or chats', Object.keys(saved).join() === 'settings', Object.keys(saved));
t('…then Chief starts again', restarts === 1);
t('backups and your project folder are untouched', fs.existsSync(path.join(backups, 'state-1.json')) && fs.readFileSync(path.join(project, 'NOTEBOOK.md'), 'utf8') === 'mine\n');
t('nothing went wrong', k.problems.length === 0, k.problems);
state.memory = ['written after the reset'];
flush();
t('Chief writes nothing over the fresh folder before it restarts', !/written after/.test(fs.readFileSync(path.join(home, 'state.json'), 'utf8')));
t('only once at a time', await throws(() => r.resetChief('keep', 'reset'), /already being reset/));

// ---- all
r.allowAnotherReset();
fill();
const a = await r.resetChief('all', 'reset');
t('all: a second old folder in the Trash, under its own name', inTrash().length === 2, inTrash());
t('…and the folder is empty: keys and settings are gone too', fs.existsSync(home) && fs.readdirSync(home).length === 0, fs.readdirSync(home));
t('…then Chief starts again, with setup', restarts === 2 && a.problems.length === 0, a);

fs.rmSync(root, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
