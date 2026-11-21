// Run with: npx tsx server/fallback.test.ts
// Where Chief and its agents go when a model is paused or out of usage.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-fallback-test-'));
let fails = 0;
const { state } = await import('./store.ts');
const { fallbackFor } = await import('./limits.ts');
const ok = { installed: true, loggedIn: true, version: '', detail: '' };
state.health = { claude: ok, codex: ok, local: ok } as any;
const pm = { role: 'pm' } as any,
  worker = { role: 'worker' } as any,
  mailer = { role: 'worker', access: ['email'] } as any;
const t = (label: string, paused: any, fallback: string, agent: any, from: string, want: any) => {
  state.settings.paused = paused;
  state.settings.fallback = fallback as any;
  state.limits = {};
  const got = fallbackFor(agent, from as any);
  if (got !== want) fails++;
  console.log(got === want ? 'ok  ' : 'FAIL', label, '→', got);
};
t('Chief on Claude, Claude+Codex paused', { claude: true, codex: true }, 'cloud', pm, 'claude', 'local');
t('worker on Claude, Claude+Codex paused', { claude: true, codex: true }, 'cloud', worker, 'claude', 'local');
t('Chief on Claude, Claude paused', { claude: true }, 'cloud', pm, 'claude', 'codex');
t('Chief on Claude, Claude paused, fallback off', { claude: true }, 'off', pm, 'claude', 'codex');
t('Chief on local, local paused', { local: true }, 'cloud', pm, 'local', 'claude');
t('Chief on local, everything paused', { local: true, claude: true, codex: true }, 'cloud', pm, 'local', null);
t('worker on local, local paused (waits)', { local: true }, 'cloud', worker, 'local', null);
t('email worker, Claude paused (waits for Claude)', { claude: true }, 'cloud', mailer, 'claude', null);
state.settings.paused = {};
state.settings.fallback = 'cloud' as any;
state.limits = { claude: { until: Date.now() + 3600e3, since: Date.now(), message: '', known: true } } as any;
state.limits.codex = state.limits.claude;
if (fallbackFor(pm, 'claude') !== null) fails++;
console.log(fallbackFor(pm, 'claude') === null ? 'ok  ' : 'FAIL', 'usage limits on both, fallback cloud: still waits (no change) →', fallbackFor(pm, 'claude'));
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
