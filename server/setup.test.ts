// Run with: npx tsx server/setup.test.ts
// The first-run setup screen: which commands it may run, the PATH Chief looks in for the tools it
// installs, and who sees it (new installs do; existing ones and demo mode don't).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-setup-test-'));
process.env.CHIEF_HOME = home;
const setup = await import('./setup.ts');

// ---- the commands
t('only known steps are accepted', setup.isAction('claude-install') && setup.isAction('codex-login') && !setup.isAction('rm -rf ~') && !setup.isAction('toString') && !setup.isAction(undefined));
t('Claude Code installs with its official installer', setup.ACTIONS['claude-install'].command === 'curl -fsSL https://claude.ai/install.sh | bash');
t('Codex installs into Chief’s own folder (no admin rights, not inside the app)', setup.ACTIONS['codex-install'].command.includes(`--prefix "${path.join(home, 'tools')}"`));
const script = setup.terminalScript('claude-login');
t('Terminal gets Chief’s PATH, then the command', script.includes('export PATH="') && script.trim().endsWith('claude auth login'), script);
const shown = await setup.openInTerminal('codex-login', false);
t('without opening Terminal, the command still comes back to show', shown.command === 'codex login' && !shown.opened);

// ---- the PATH
const extra = setup.extraPath();
t('Chief looks where Claude’s installer and the setup screen put the tools', extra.includes(path.join(os.homedir(), '.local', 'bin')) && extra.includes(path.join(home, 'tools', 'bin')));
t('… and next to the Node running Chief (the one inside the downloaded app)', extra.includes(path.dirname(process.execPath)));
const merged = setup.withExtraPath('/usr/bin:/bin');
t('the user’s own PATH comes first, extras after, no duplicates', merged.startsWith('/usr/bin:/bin:') && merged.split(':').length === new Set(merged.split(':')).size, merged);
t(
  'it’s applied to Chief’s own PATH at start',
  extra.every((d) => process.env.PATH!.split(':').includes(d)),
);

// ---- who sees the setup screen (each case loads the store fresh in its own process)
const doneAt = (state: object | null, mock = false) => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-setup-test-'));
  if (state) fs.writeFileSync(path.join(h, 'state.json'), JSON.stringify(state));
  const out = execFileSync(process.execPath, ['--import', 'tsx', '-e', "import('./server/store.ts').then((m) => { console.log('DONE=' + m.state.settings.setupDoneAt); process.exit(0); })"], {
    env: { ...process.env, CHIEF_HOME: h, CHIEF_MOCK: mock ? '1' : '' },
    encoding: 'utf8',
  });
  return Number(/DONE=(\d+)/.exec(out)?.[1] ?? -1);
};
t('a new install sees it', doneAt(null) === 0);
t('an install from before it existed doesn’t', doneAt({ settings: { autonomy: 'auto' }, projects: [] }) > 0);
t('once done, it stays done', doneAt({ settings: { setupDoneAt: 1234 } }) === 1234);
t('after “Run setup again”, it shows again', doneAt({ settings: { setupDoneAt: 0 } }) === 0);
t('demo mode skips it', doneAt(null, true) > 0);

// ---- a test copy with a stand-in home folder never touches the Keychain (macOS would offer to reset it)
const keychainWith = (env: Record<string, string>) =>
  execFileSync(process.execPath, ['--import', 'tsx', '-e', "import('./server/secrets.ts').then((m) => { console.log('KC=' + m.usingKeychain()); process.exit(0); })"], {
    env: { ...process.env, CHIEF_SECRETS: '', ...env },
    encoding: 'utf8',
  }).includes('KC=true');
const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-setup-test-'));
t('a stand-in HOME with its own .chief keeps secrets in files', !keychainWith({ HOME: fakeHome, CHIEF_HOME: path.join(fakeHome, '.chief') }));
t('the real ~/.chief still uses the Keychain', process.platform !== 'darwin' || keychainWith({ HOME: os.userInfo().homedir, CHIEF_HOME: path.join(os.userInfo().homedir, '.chief') }));

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
