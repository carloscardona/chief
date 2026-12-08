// Run with: npm test
// Agents over the Agent Client Protocol (server/acp.ts): every ACP agent is a full provider (a name,
// a model setting, health), the model a turn uses when none is named, and the setup route. How a
// turn runs is tested with OpenCode's stand-in in server/opencode.test.ts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-acp-test-'));
process.env.CHIEF_HOME = home;

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const { ACP_IDS, isAcpId } = await import('../shared/acp.ts');
const { ACP, acpModel, acpRouter } = await import('./acp.ts');
const { ACP_MODEL_SETTING, ALL_PROVIDERS, PROVIDER_LABEL } = await import('../shared/models.ts');
const { PROVIDER_NAME } = await import('./limits.ts');
const { NAME } = await import('../shared/modelDefaults.ts');
const { state } = await import('./store.ts');

// ---- One list of names: every provider has one, and the screens' own wordings come from it.
t(
  'every provider has a name',
  [...ALL_PROVIDERS, 'mock' as const].every((p) => !!PROVIDER_LABEL[p]),
  PROVIDER_LABEL,
);
t('the usage-limit banner names OpenCode (its list used to leave it out)', PROVIDER_LABEL.opencode === 'OpenCode');
t('sentences say “the local model”, from the same list', PROVIDER_NAME.local === 'the local model' && PROVIDER_NAME.opencode === 'OpenCode');
t('Defaults keeps its own wording for local and OpenCode', NAME.local === 'Local model' && NAME.opencode === 'OpenCode free models' && NAME.claude === 'Claude');

// ---- Every ACP agent is a provider of its own.
t('OpenCode is an ACP agent; Claude and OpenRouter aren’t', isAcpId('opencode') && !isAcpId('claude') && !isAcpId('openrouter') && !isAcpId(undefined));
for (const id of ACP_IDS) {
  t(`${id}: in the provider list`, ALL_PROVIDERS.includes(id));
  t(`${id}: its entry is its own`, ACP[id].id === id && !!ACP[id].name && ACP[id].args.length > 0);
  t(`${id}: has a model setting`, typeof state.settings[ACP_MODEL_SETTING[id]] === 'string');
  t(`${id}: has a health slot from the start`, !!state.health[id]);
}

// ---- The model a turn uses when none is named.
const free = [
  { id: 'opencode/deepseek-v4.1-flash-free', label: 'DeepSeek', note: '' },
  { id: 'opencode/hy4-flash-free', label: 'HY4', note: '' },
  { id: 'opencode/big-pickle', label: 'Big Pickle', note: '' },
];
state.health.opencode = { installed: true, loggedIn: true, version: 'OpenCode 2.4.5', detail: '', catalog: free };
state.settings.opencodeModel = '';
t('nothing chosen: the first switched on (one that keeps nothing)', acpModel('opencode') === 'opencode/deepseek-v4.1-flash-free', acpModel('opencode'));
state.settings.opencodeModel = 'opencode/hy4-flash-free';
t('a model chosen and switched on: that one', acpModel('opencode') === 'opencode/hy4-flash-free', acpModel('opencode'));
state.settings.opencodeModel = 'opencode/big-pickle';
t('a model chosen but switched off (it may keep what you send): the first switched on instead', acpModel('opencode') === 'opencode/deepseek-v4.1-flash-free', acpModel('opencode'));
state.health.opencode = { installed: true, loggedIn: false, version: '', detail: '', catalog: [] };
t('no models at all: none, so the turn says to switch one on', acpModel('opencode') === '', acpModel('opencode'));

// ---- The setup route: only a known agent.
const app = express().use(acpRouter(async () => {}));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const port = (server.address() as AddressInfo).port;
const res = await fetch(`http://127.0.0.1:${port}/acp/not-an-agent/setup`, { method: 'POST' });
t('setting up an agent Chief doesn’t know: refused', res.status === 404, res.status);
server.close();

fs.rmSync(home, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
