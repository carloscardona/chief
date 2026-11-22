// Run with: npx tsx server/files.test.ts
// Downloads: only files inside a project folder or Chief's workspaces open, never keys, Chief's own
// data, folders, or anything a link points out to. Plus the project's recent-files list, the upload
// size setting, and cleaning up old uploads.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chief-files-test-')));
process.env.CHIEF_HOME = path.join(home, '.chief');
const proj = path.join(home, 'proj');
const outside = path.join(home, 'outside');
for (const d of [proj, outside, path.join(proj, 'node_modules', 'x'), path.join(proj, 'out')]) fs.mkdirSync(d, { recursive: true });
fs.mkdirSync(process.env.CHIEF_HOME, { recursive: true });
const now = Date.now();
fs.writeFileSync(
  path.join(process.env.CHIEF_HOME, 'state.json'),
  JSON.stringify({ settings: {}, projects: [{ id: 'pr_1', name: 'Trip', path: proj, status: 'active', createdAt: now, updatedAt: now }] }),
);
fs.writeFileSync(path.join(proj, 'out', 'plan.pdf'), '%PDF');
fs.writeFileSync(path.join(proj, '.env'), 'KEY=1');
fs.writeFileSync(path.join(proj, 'id_rsa'), 'secret');
fs.writeFileSync(path.join(proj, 'node_modules', 'x', 'index.js'), 'x');
fs.writeFileSync(path.join(outside, 'private.txt'), 'nope');
fs.symlinkSync(path.join(outside, 'private.txt'), path.join(proj, 'sneaky.txt'));

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};
const refused = (f: () => unknown) => {
  try {
    f();
    return false;
  } catch {
    return true;
  }
};

const { state, WORKSPACES } = await import('./store.ts');
const { resolveDownload, recentFiles } = await import('./files.ts');
const { saveUpload, cleanUploads, uploadLimit, uploadsUsage } = await import('./uploads.ts');

// Downloads.
const ok = resolveDownload(path.join(proj, 'out', 'plan.pdf'));
t('a file in a project folder opens', ok.name === 'plan.pdf' && ok.type === 'application/pdf');
fs.mkdirSync(path.join(WORKSPACES, '_scratch'), { recursive: true });
fs.writeFileSync(path.join(WORKSPACES, '_scratch', 'notes.md'), '# hi');
t('so does one in the workspaces (errands)', resolveDownload(path.join(WORKSPACES, '_scratch', 'notes.md')).name === 'notes.md');
t('a file outside them doesn’t', refused(() => resolveDownload(path.join(outside, 'private.txt'))) && refused(() => resolveDownload('/etc/hosts')));
t(
  'nor ../ out of a project',
  refused(() => resolveDownload(`${proj}/../outside/private.txt`)),
);
t(
  'nor a link pointing outside',
  refused(() => resolveDownload(path.join(proj, 'sneaky.txt'))),
);
t('nor .env or key files', refused(() => resolveDownload(path.join(proj, '.env'))) && refused(() => resolveDownload(path.join(proj, 'id_rsa'))));
t(
  'nor Chief’s own state',
  refused(() => resolveDownload(path.join(process.env.CHIEF_HOME!, 'state.json'))),
);
t(
  'nor a folder',
  refused(() => resolveDownload(path.join(proj, 'out'))),
);
t('nor a relative path or nothing', refused(() => resolveDownload('out/plan.pdf')) && refused(() => resolveDownload('')));
t(
  'nor a file that isn’t there',
  refused(() => resolveDownload(path.join(proj, 'nope.pdf'))),
);

// The project's Files list.
const list = recentFiles('pr_1').files.map((f) => f.rel);
t('the Files list has the project’s files', list.includes(path.join('out', 'plan.pdf')), list);
t('but not dependencies or secrets', !list.some((r) => r.includes('node_modules') || r === '.env' || r === 'id_rsa'), list);
t(
  'an unknown project is refused',
  refused(() => recentFiles('pr_nope')),
);

// The size setting.
state.settings.uploadLimitMb = 1;
t('the limit follows the setting', uploadLimit() === 1024 * 1024);
t(
  'a file over it is refused',
  refused(() => saveUpload('main', 'big.bin', Buffer.alloc(1024 * 1024 + 1))),
);
state.settings.uploadLimitMb = 50;

// Cleanup.
const day = 86_400_000;
const a = saveUpload('main', 'old.txt', Buffer.from('old'));
const b = saveUpload('pr_1', 'recent.txt', Buffer.from('new'));
const c = saveUpload('main', 'touched.txt', Buffer.from('in use'));
const d = saveUpload('main', 'from-bot.txt', Buffer.from('bot'), 'Grok Bot');
t('uploads are recorded, with the bot that sent one', state.uploads.length === 4 && state.uploads[3].bot === 'Grok Bot');
const unlisted = path.join(WORKSPACES, '_uploads', 'agent-made.txt');
fs.writeFileSync(unlisted, 'not an upload');
// Age them: a, c and d were saved 40 days ago; c was changed yesterday; b is new.
for (const u of state.uploads) if (u.path !== b.path) u.at = now - 40 * day;
const old = (now - 40 * day) / 1000;
for (const f of [a.path, d.path, unlisted]) fs.utimesSync(f, old, old);
fs.utimesSync(c.path, (now - day) / 1000, (now - day) / 1000);
t('the usage counts recorded uploads', uploadsUsage().count === 4);
t('0 keeps everything', cleanUploads(0, now).deleted === 0 && fs.existsSync(a.path));
const r = cleanUploads(30, now);
t('30 days: old uploads go', r.deleted === 2 && !fs.existsSync(a.path) && !fs.existsSync(d.path), r);
t('and are listed as removed, for old messages', state.removedUploads.includes(a.path) && state.removedUploads.includes(d.path) && !state.removedUploads.includes(c.path));
t('a recent one stays', fs.existsSync(b.path));
t('one changed recently stays (something may be using it)', fs.existsSync(c.path));
t('a file that isn’t an upload is never touched', fs.existsSync(unlisted));
t('the deleted ones leave the record', state.uploads.length === 2 && uploadsUsage().count === 2);
fs.unlinkSync(b.path);
cleanUploads(30, now);
t('ones already gone leave it too', state.uploads.length === 1);

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
