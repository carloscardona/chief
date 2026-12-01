// Run with: npx tsx server/uninstall.test.ts
// Removing Chief (uninstall.ts): only Chief's own folders are ever removed, and only to the Trash;
// "keep" keeps the data, "takeaway" saves it to Downloads first, "all" removes it; nothing happens
// without a yes on the Mac's screen, or for the full removal without typing "remove".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-uninstall-test-'));
const home = path.join(root, '.chief');
const backups = path.join(root, '.chief-backups');
const trash = path.join(root, 'Trash');
const downloads = path.join(root, 'Downloads');
const project = path.join(root, 'my-project');
for (const d of [home, backups, downloads, project, path.join(home, 'playbooks')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(home, 'playbooks', 'price-check.md'), '# Price check\n');
fs.writeFileSync(path.join(backups, 'state-1.json'), '{}');
fs.writeFileSync(path.join(project, 'NOTEBOOK.md'), 'mine\n');
Object.assign(process.env, { CHIEF_HOME: home, CHIEF_BACKUPS: backups, CHIEF_TRASH: trash, CHIEF_DOWNLOADS: downloads, CHIEF_MAC_APP: '1', CHIEF_CONFIRM: 'no' });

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

const { state, bus } = await import('./store.ts');
const u = await import('./uninstall.ts');
state.memory = ['Prefers short answers'];
state.projects.push({ id: 'pr_1', name: 'Mine', path: project } as any);
const heard: unknown[] = [];
bus.on('removed', (r) => heard.push(r));

// ---- only Chief's own folders
const me = os.homedir();
t('never the disk', !u.removable('/'));
t('never your home folder', !u.removable(me));
t('never a folder that holds your home', !u.removable(path.dirname(me)));
t('never another folder of yours', !u.removable(path.join(me, 'Documents')) && !u.removable(path.join(me, 'Library')));
t('a folder that doesn’t exist isn’t removed', !u.removable(path.join(root, 'nope')));
t('Chief’s data folder and its backups are', u.removable(home) && u.removable(backups));

// ---- what each choice does
const plan = (m: any) => u.removalPlan(m);
const of = (m: any, re: RegExp) => plan(m).find((i) => re.test(i.what));
t('keep: the data stays', of('keep', /chats, projects/)?.action === 'keep' && of('keep', /backups/)?.action === 'keep');
t('all: the data goes', of('all', /chats, projects/)?.action === 'remove' && of('all', /chats, projects/)?.path === home && (of('all', /chats/)?.bytes ?? 0) > 0);
t('takeaway: saved to Downloads first', of('takeaway', /takeaway/)?.action === 'save' && of('takeaway', /takeaway/)!.path!.startsWith(downloads));
t(
  'every choice says project folders are never touched',
  ['keep', 'takeaway', 'all'].every((m) => of(m, /project folders/)?.action === 'keep'),
);
t(
  'the app and starting at login always go',
  ['keep', 'all'].every((m) => of(m, /Chief app/)?.action === 'remove' && of(m, /login/)?.action === 'remove'),
);

t(
  'a test copy without its own backups folder never lists the real backups',
  (() => {
    const saved = process.env.CHIEF_BACKUPS;
    delete process.env.CHIEF_BACKUPS;
    const listed = plan('all').some((i) => /backups/.test(i.what));
    process.env.CHIEF_BACKUPS = saved;
    return !listed;
  })(),
);

// ---- asking first
t('an unknown choice is refused', await throws(() => u.removeChief('everything' as any, ''), /keep, takeaway or all/));
t('removing the data needs "remove" typed', await throws(() => u.removeChief('all', 'yes'), /Type remove/));
t('nothing happens without a yes on the Mac’s screen', (await throws(() => u.removeChief('all', 'remove'), /yes on the Mac/)) && fs.existsSync(home) && !heard.length);

// ---- keep
process.env.CHIEF_CONFIRM = 'yes';
const kept = await u.removeChief('keep', '');
t('keep: the data is still there', fs.existsSync(path.join(home, 'playbooks', 'price-check.md')) && fs.existsSync(backups) && kept.done.some((d) => /Kept your data/.test(d)), kept);
t('…and the app is told to remove itself', (heard[0] as any)?.mode === 'keep');
t('only once at a time', await throws(() => u.removeChief('keep', ''), /already being removed/));
u.resetRemoval();

// ---- takeaway
const r = await u.removeChief('takeaway', 'Remove');
const saved = fs.readdirSync(downloads).find((n) => n.startsWith('Chief takeaway'));
const dest = path.join(downloads, saved ?? 'x');
t(
  'takeaway: playbooks, memory and a note are saved',
  fs.existsSync(path.join(dest, 'playbooks', 'price-check.md')) && /Prefers short answers/.test(fs.readFileSync(path.join(dest, 'memory.md'), 'utf8')) && fs.existsSync(path.join(dest, 'README.txt')),
  r,
);
t(
  '…then the data and backups go to the Trash, not deleted',
  !fs.existsSync(home) && !fs.existsSync(backups) && fs.readdirSync(trash).some((n) => n.startsWith('chief ')) && fs.readdirSync(trash).some((n) => n.startsWith('chief-backups ')),
  fs.readdirSync(trash),
);
t('your project folder is untouched', fs.readFileSync(path.join(project, 'NOTEBOOK.md'), 'utf8') === 'mine\n');
t('nothing went wrong', r.problems.length === 0, r.problems);
state.memory = ['changed after removal'];
(await import('./store.ts')).flush();
t('Chief writes nothing to its folder afterwards', !fs.existsSync(home));

fs.rmSync(root, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
