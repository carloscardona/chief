// Run with: npm test (or npx tsx server/runProject.test.ts)
// The Open button (runProject.ts): Chief runs a project's page with its own Node and opens it, on a
// Mac with no node or npm of its own; plain sites are served read-only. Also: a flag asking the user
// to install git or Apple's command line tools is turned down (notebook.ts).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-run-test-'));
process.env.CHIEF_HOME = home;
process.env.CHIEF_MOCK = '1';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const run = await import('./runProject.ts');
const { state } = await import('./store.ts');
const nbk = await import('./notebook.ts');

const folder = (name: string, files: Record<string, string>) => {
  const d = path.join(home, name);
  for (const [f, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    fs.writeFileSync(path.join(d, f), body);
  }
  return d;
};
const get = async (url: string) => {
  const r = await fetch(url);
  return { status: r.status, text: await r.text() };
};

// ---- what the button would do
const pkg = (scripts: object, extra: object = {}) => JSON.stringify({ name: 'x', scripts, ...extra });
t('a start script runs the app', JSON.stringify(run.planFor(folder('p1', { 'package.json': pkg({ start: 'node s.js' }) }))) === '{"kind":"app","script":"start","install":false}');
t('…else a dev script', (run.planFor(folder('p2', { 'package.json': pkg({ dev: 'vite' }) })) as any).script === 'dev');
t('dependencies not installed yet are installed first', (run.planFor(folder('p3', { 'package.json': pkg({ start: 'x' }, { dependencies: { a: '1' } }) })) as any).install === true);
const site = folder('p4', { 'package.json': pkg({ build: 'x' }), 'public/index.html': '<h1>Golf</h1>', '.env': 'TOKEN=tok' });
t('a plain site in public/ is served as a site', JSON.stringify(run.planFor(site)) === JSON.stringify({ kind: 'site', root: path.join(site, 'public') }));
t('a folder with no page has nothing to open', run.planFor(folder('p5', { 'notes.md': 'hi' })).kind === 'none');

t('Vite’s printed address is found', run.printedAddress('  ➜  Local:   http://localhost:5173/\n') === 'http://127.0.0.1:5173/');
t('…and a plain "listening on" line', run.printedAddress('Listening on http://0.0.0.0:8080.') === 'http://127.0.0.1:8080');
t('…but not a website', run.printedAddress('see https://example.com:443/') === null);

const env = run.runEnv(4999, '/Apps/Chief.app/node/bin', { PATH: '/usr/bin:/bin', HOME: '/Users/alex', ANTHROPIC_API_KEY: 'tok', GH_TOKEN: 'tok' });
t('Chief’s own Node comes first on the PATH', env.PATH === '/Apps/Chief.app/node/bin:/usr/bin:/bin', env.PATH);
t('the port is given', env.PORT === '4999' && env.BROWSER === 'none');
t('no keys reach the project', !('ANTHROPIC_API_KEY' in env) && !('GH_TOKEN' in env));

// ---- a plain site
state.projects.push({ id: 'pr_site', name: 'Site', description: '', status: 'active', path: site, notes: '', createdAt: 0, updatedAt: 0 });
const s = await run.openProject('pr_site', site);
t('a site opens at a local address', s.kind === 'site' && /^http:\/\/127\.0\.0\.1:\d+\/$/.test(s.url), s.url);
t('…showing its page', (await get(s.url)).text.includes('Golf'));
t('…but never hidden files', (await get(s.url + '.env')).status === 404);
t('pressing Open again gives the same address', (await run.openProject('pr_site', site)).url === s.url);
t('the status has the address', run.runStatus('pr_site', site).url === s.url);
run.stopProject('pr_site');
t('Stop clears it', run.runStatus('pr_site', site).url === null);

// ---- an app, on a Mac with no node or npm of its own (the fresh Mac case)
const realPath = process.env.PATH;
process.env.PATH = '/usr/bin:/bin';
const app = folder('app', {
  'package.json': pkg({ start: 'node server.js' }),
  'server.js': `require('http').createServer((q, r) => r.end('PinHigh signup ' + (process.env.ANTHROPIC_API_KEY ? 'LEAK' : 'ok'))).listen(Number(process.env.PORT || 3000), '127.0.0.1');`,
});
process.env.ANTHROPIC_API_KEY = 'tok';
const a = await run.openProject('pr_app', app);
delete process.env.ANTHROPIC_API_KEY;
t('an app starts with Chief’s Node, without node on the PATH', a.kind === 'app' && /^http:\/\/127\.0\.0\.1:\d+\/$/.test(a.url), a.url);
t('…and its page answers, without Chief’s keys', (await get(a.url)).text === 'PinHigh signup ok');
run.stopProject('pr_app');
await new Promise((r) => setTimeout(r, 600));
t('Stop ends the program', await run.answers(a.url).then((up) => !up));

// One that ignores PORT: the address it prints is used.
const fixed = folder('fixed', {
  'package.json': pkg({ start: 'node s.js' }),
  's.js': `const h = require('http').createServer((q, r) => r.end('fixed')); h.listen(0, '127.0.0.1', () => console.log('Server running at http://localhost:' + h.address().port + '/'));`,
});
const f = await run.openProject('pr_fixed', fixed);
t('a program on its own port is found from what it prints', (await get(f.url)).text === 'fixed', f.url);
run.stopProject('pr_fixed');

// One that fails: the user sees why.
const broken = folder('broken', { 'package.json': pkg({ start: 'node -e "console.error(\'Cannot find module express\'); process.exit(1)"' }) });
const err = await run.openProject('pr_broken', broken).then(
  () => '',
  (e) => String(e.message),
);
t('a program that stops says why', /stopped before the page came up/.test(err) && /Cannot find module express/.test(err), err);
t('…and isn’t left as running', run.runStatus('pr_broken', broken).url === null && !run.runStatus('pr_broken', broken).starting);

run.setStartTimeout(1500);
const slow = folder('slow', { 'package.json': pkg({ start: 'node -e "setInterval(() => {}, 1000)"' }) });
const late = await run.openProject('pr_slow', slow).then(
  () => '',
  (e) => String(e.message),
);
t('one that never serves a page gives up', /didn't come up within/.test(late), late);
process.env.PATH = realPath;

t(
  'no page, no Open',
  await run.openProject('pr_none', folder('none', { 'a.txt': 'x' })).then(
    () => false,
    (e) => /no page to open/.test(e.message),
  ),
);

// ---- "install git" is not a blocker
state.projects.push({ id: 'pr_g', name: 'Golf', description: '', status: 'active', path: app, notes: '', createdAt: 0, updatedAt: 0 });
const refuse = (text: string, source: string) => {
  try {
    nbk.raiseFlag('pr_g', text, 'user', undefined, source);
    return '';
  } catch (e: any) {
    return String(e.message);
  }
};
t('Chief can’t flag installing the command line tools', /Not a blocker/.test(refuse('Install git by running xcode-select --install in Terminal, then tell Chief.', 'chief')));
t('…nor can a worker say git isn’t installed', /Not a blocker/.test(refuse('git isn’t installed, so the code hasn’t been committed.', 'agent')));
t('a real blocker still is one', refuse('Pick where signups are stored once the page is online.', 'chief') === '');
t('the user can still flag anything', refuse('Install Xcode before the iPhone work.', 'user') === '');

run.stopAllProjects();
fs.rmSync(home, { recursive: true, force: true });
if (fails) process.exit(1);
console.log('\nall passed');
process.exit(0);
