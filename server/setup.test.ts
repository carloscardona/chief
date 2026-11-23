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

// ---- signing in finds connectors right away
{
  const off = { installed: true, loggedIn: false };
  const on = { installed: true, loggedIn: true };
  t('signing in to Claude counts as newly ready', setup.newlyReady({ claude: off, codex: off }, { claude: on, codex: off }));
  t('installing and signing in to Codex too', setup.newlyReady({ claude: on, codex: undefined }, { claude: on, codex: on }));
  t('already ready: not again', !setup.newlyReady({ claude: on, codex: off }, { claude: on, codex: off }));
  t('the first check after Chief starts isn’t', !setup.newlyReady({ claude: { installed: false, loggedIn: false, detail: 'checking…' } }, { claude: on }));
  t('signing out isn’t', !setup.newlyReady({ claude: on, codex: on }, { claude: off, codex: on }));
}

// ---- a new install: every connector starts off (the old Gmail/Calendar/Airtable switches too)
{
  const { state } = await import('./store.ts');
  const hub = await import('./connectorHub.ts');
  t(
    'new install: the old switches are off',
    Object.values(state.settings.connectors).every((v) => v === false),
    state.settings.connectors,
  );
  t(
    '… so Gmail, Calendar and Airtable start off',
    ['gmail', 'google_calendar', 'airtable'].every((id) => hub.prefOf(id).mode === 'off'),
  );
}

// ---- the setup screen's steps: honest buttons and a summary of what's set
{
  const st = await import('../shared/setupSteps.ts');
  t(
    'only the AI account is required',
    st.SETUP_STEPS.filter((x) => x.kind === 'required')
      .map((x) => x.id)
      .join() === 'accounts',
  );
  t(
    'every step with choices says where they are in Settings',
    st.SETUP_STEPS.filter((x) => ['required', 'preset', 'optional'].includes(x.kind)).every((x) => x.where?.startsWith('Settings ›')),
  );
  const lbl = (id: any, accountReady = true, phoneOn = false) => st.primaryLabel(id, { accountReady, phoneOn });
  t(
    'no "Skip" anywhere: Continue keeps what’s shown',
    ['safety', 'connectors', 'extras'].every((id) => lbl(id) === 'Continue'),
  );
  t('no AI account: the button says so', lbl('accounts', false) === 'Continue without an AI account' && lbl('accounts', true) === 'Continue');
  t('phone not set up: Set up later; once on: Continue', lbl('phone') === 'Set up later' && lbl('phone', true, true) === 'Continue');
  t('first and last steps', lbl('welcome') === 'Get started' && lbl('done') === 'Open Chief');
  const sum = st.setupSummary({
    settings: { autonomy: 'auto', approvals: 'risky', checkins: { mode: 'morning', morning: '08:00', evening: '18:00', allClear: false } },
    health: { claude: { installed: true, loggedIn: true }, codex: { installed: false, loggedIn: false }, local: undefined },
    connectors: [
      { name: 'Gmail', mode: 'read' },
      { name: 'Airtable', mode: 'edit' },
      { name: 'Notion', mode: 'off' },
    ],
    phoneOn: false,
  });
  const v = Object.fromEntries(sum.map((x) => [x.label, x.value]));
  t('summary: accounts', v['AI accounts'] === 'Claude ✓ · Codex not set up', v['AI accounts']);
  t('summary: safety', v.Safety === 'Balanced, asks you before risky steps', v.Safety);
  t('summary: only connectors that are on', v.Connectors === 'Gmail (read), Airtable (read + changes)', v.Connectors);
  t('summary: the default check-in is shown as set', v['Daily check-in'] === 'every morning at 8:00', v['Daily check-in']);
  t('summary: local models and phone', v['Local models'] === 'not set up' && v.Phone === 'not set up');
  t(
    'every summary line leads back to its step',
    sum.every((x) => st.SETUP_STEPS.some((s2) => s2.id === x.step)),
  );
}

// ---- the commands
t('only known steps are accepted', setup.isAction('claude-install') && setup.isAction('codex-login') && !setup.isAction('rm -rf ~') && !setup.isAction('toString') && !setup.isAction(undefined));
t('Claude Code installs with its official installer', setup.ACTIONS['claude-install'].command === 'curl -fsSL https://claude.ai/install.sh | bash');
t('Codex installs into Chief’s own folder (no admin rights, not inside the app)', setup.ACTIONS['codex-install'].command.includes(`--prefix "${path.join(home, 'tools')}"`));
const script = setup.terminalScript('claude-login');
t('Terminal gets Chief’s PATH, then the command', script.includes('export PATH="') && script.trim().endsWith('claude auth login'), script);
const shown = await setup.openInTerminal('codex-login', false);
t('without opening Terminal, the command still comes back to show', shown.command.endsWith(' codex login') && !shown.opened, shown.command);
{
  // Copied into a Terminal that has no Node or Codex of its own, the shown command still works.
  const c = setup.shownCommand('codex-install');
  t('the shown Codex install says where Chief’s Node and npm are', c.startsWith('PATH="') && c.includes(path.dirname(process.execPath)) && c.endsWith(setup.ACTIONS['codex-install'].command), c);
  t('… and so does signing in to Codex', setup.shownCommand('codex-login').includes(path.join(home, 'tools', 'bin')));
  t('Claude’s installer is shown as it is', setup.shownCommand('claude-install') === setup.ACTIONS['claude-install'].command);
  t('the setup screen gets the shown commands', setup.shownActions()['codex-install'].command === c);
}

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

// ---- demo mode shows a made-up Tailscale address and never asks the real Tailscale
const demo = execFileSync(
  process.execPath,
  [
    '--import',
    'tsx',
    '-e',
    "import('./server/tailnet.ts').then(async (m) => { const a = await m.refreshTailnet(4487); const host1 = a.host, serving1 = a.serving; const b = await m.setServing(true, 4487); console.log('DEMO=' + JSON.stringify({ host1, serving1, serving2: b.serving, url: b.url, who: await m.whois('100.64.0.1') })); process.exit(0); })",
  ],
  { env: { ...process.env, CHIEF_MOCK: '1', PATH: '/usr/bin:/bin' }, encoding: 'utf8' },
);
const d = JSON.parse(/DEMO=(.*)/.exec(demo)?.[1] ?? '{}');
t('demo mode shows a made-up address', d.host1 === 'my-mac.tail1234.ts.net' && d.url === 'https://my-mac.tail1234.ts.net', d);
t('… its phone-access switch is pretend (off, then on)', d.serving1 === false && d.serving2 === true);
t('… and it never looks up real devices', d.who === null);

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
