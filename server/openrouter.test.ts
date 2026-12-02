// Run with: npx tsx server/openrouter.test.ts
// OpenRouter: its model list, prices and costs, where the key lives, how Claude Code is started,
// and that work never moves there on its own.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-openrouter-test-'));
process.env.ANTHROPIC_API_KEY = 'sk-ant-users-own-key';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const { parseOpenRouterModels, priceNote, costOf, OPENROUTER } = await import('../shared/openrouter.ts');
const { claudeArgs, hostedEnv, hostedTestCommand, openrouterHealth, parseClaude } = await import('./providers.ts');
const { state, HOME } = await import('./store.ts');
const { saveOpenRouterKey, removeOpenRouter, openrouterRun, hasOpenRouter, publishOpenRouter } = await import('./openrouter.ts');
const { fallbackFor } = await import('./limits.ts');
const { catalog, enabledModels, emptyModelPrefs } = await import('../shared/models.ts');
const { hostedModel } = await import('./agents.ts');

// ---- the model list
const list = {
  data: [
    {
      id: 'google/gemini-4-neon',
      name: 'Google: Gemini 4 Neon',
      context_length: 1048576,
      pricing: { prompt: '0.0000003', completion: '0.0000025', input_cache_read: '0.00000003' },
      supported_parameters: ['tools', 'tool_choice'],
    },
    { id: 'google/gemini-4-neon:batch', name: 'Gemini batch', pricing: { prompt: '0.00000015', completion: '0.0000012' }, supported_parameters: ['tools'] },
    { id: 'some/text-only', name: 'No tools', pricing: { prompt: '0', completion: '0' }, supported_parameters: ['temperature'] },
    { id: 'moonshotai/kimi-k3:free', name: 'Kimi K3 (free)', context_length: 262144, pricing: { prompt: '0', completion: '0' }, supported_parameters: ['tools'] },
    { id: '-bad id', name: 'Bad', pricing: {}, supported_parameters: ['tools'] },
    { id: 'z-ai/glm-5.3', name: '', context_length: 200000, pricing: { prompt: 'n/a' }, supported_parameters: ['tools'] },
  ],
};
const ms = parseOpenRouterModels(list);
t(
  'only models that can use tools, no batch variants, no bad ids',
  ms.map((m) => m.id).join() === 'google/gemini-4-neon,moonshotai/kimi-k3:free,z-ai/glm-5.3',
  ms.map((m) => m.id),
);
t('names and prices kept', ms[0].label === 'Google: Gemini 4 Neon' && ms[0].price?.in === 3e-7 && ms[0].price?.cacheRead === 3e-8);
t('price and context in the note', ms[0].note === '$0.30 in / $2.50 out per million tokens · 1M context', ms[0].note);
t('free models say so', ms[1].note === 'Free · 262k context', ms[1].note);
t('no usable price: no price, the id as its name', ms[2].price === undefined && ms[2].label === 'z-ai/glm-5.3' && ms[2].note === '200k context', ms[2]);
t('a broken list gives nothing', parseOpenRouterModels({ nope: 1 }).length === 0 && parseOpenRouterModels(null).length === 0);
t('price note for pricier models', priceNote({ in: 15e-6, out: 75e-6 }) === '$15 in / $75 out per million tokens', priceNote({ in: 15e-6, out: 75e-6 }));

// ---- what a turn costs
const p = { in: 1e-6, out: 4e-6, cacheRead: 1e-7 };
t('cost: input, output and cached input at their prices', Math.abs(costOf(p, { input: 1000, output: 500, cacheRead: 10000 }) - (0.001 + 0.002 + 0.001)) < 1e-12);
t('cost: cache writes without a price count as input', Math.abs(costOf(p, { input: 0, output: 0, cacheWrite: 1000 }) - 0.001) < 1e-12);
t('cost: unknown price is 0 (not a guess)', costOf(undefined, { input: 1e6, output: 1e6 }) === 0);

// ---- Claude Code's stream: each answer's token counts, for live pricing
const got: any[] = [];
parseClaude(
  { type: 'assistant', message: { id: 'msg_1', model: 'google/gemini-4-neon', content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 } } },
  (n) => got.push(n),
  { todos: [] },
);
parseClaude({ type: 'result', result: 'done', usage: { input_tokens: 20, output_tokens: 7, cache_creation_input_tokens: 3 } }, (n) => got.push(n), { todos: [] });
const u = got.find((n) => n.kind === 'usage');
t('an answer’s usage is reported with its id', u?.id === 'msg_1' && u.usage.input === 10 && u.usage.output === 5 && u.usage.cacheRead === 100, u);
const r = got.find((n) => n.kind === 'result');
t('the turn’s total usage comes with the result', r?.usage?.input === 20 && r.usage.output === 7 && r.usage.cacheWrite === 3, r?.usage);

const live: any[] = [];
const st: any = { todos: [] };
parseClaude({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_9', usage: { input_tokens: 400, output_tokens: 1 } } } }, (n) => live.push(n), st);
parseClaude({ type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 900 } } }, (n) => live.push(n), st);
t(
  'a streaming answer reports its real output count before the turn ends',
  live.length === 2 && live[1].id === 'msg_9' && live[1].usage.input === 400 && live[1].usage.output === 900,
  live.map((n) => n.usage),
);

// ---- the key
t('not set up at first', !hasOpenRouter() && (publishOpenRouter(), state.openrouter === null));
const KEY = 'sk-or-v1-test0123456789abcdefWXYZ';
let threw = '';
try {
  await saveOpenRouterKey(KEY, async () => {
    throw new Error('OpenRouter didn’t accept that key.');
  });
} catch (e: any) {
  threw = e.message;
}
t('a key OpenRouter refuses isn’t saved', !!threw && !hasOpenRouter(), threw);
await saveOpenRouterKey(`  ${KEY} `, async () => ({ usage: 1.5, limit: 10, remaining: 8.5, free: false, checkedAt: Date.now() }));
t('an accepted key is saved', hasOpenRouter());
t(
  'the app sees the key’s end and its credit, never the key',
  state.openrouter?.key === 'ending …WXYZ' && state.openrouter.remaining === 8.5 && state.openrouter.limit === 10 && !JSON.stringify(state).includes(KEY),
  state.openrouter,
);
const file = path.join(HOME, 'openrouter.json');
t('openrouter.json is readable only by the user', (fs.statSync(file).mode & 0o777) === 0o600);
const run = openrouterRun();
t('runs go to openrouter.ai/api', run.baseUrl === 'https://openrouter.ai/api' && run.baseUrl === OPENROUTER.baseUrl);
// It reads the file with /usr/bin/plutil (or the Keychain with /usr/bin/security): macOS only.
if (process.platform === 'darwin') t('the key command prints exactly the key', execFileSync('/bin/sh', ['-c', run.keyCommand], { encoding: 'utf8' }) === KEY);
else console.log('skip  the key command reads the key with macOS’s plutil');

// ---- how Claude Code is started
const base = {
  provider: 'openrouter' as const,
  prompt: 'p',
  systemPrompt: 'CHIEF',
  cwd: '/tmp',
  sessionId: '00000000-0000-0000-0000-000000000000',
  resume: false,
  autonomy: 'auto' as const,
  onEvent: () => {},
};
const w = claudeArgs({ ...base, role: 'worker', model: 'google/gemini-4-neon', hosted: run, gate: { gateUrl: 'http://127.0.0.1:1/g', hookCommand: 'h' }, maxBudgetUsd: 2 });
const after = (flag: string) => w[w.indexOf(flag) + 1];
t('bare, key from apiKeyHelper', w.includes('--bare') && JSON.parse(after('--settings')).apiKeyHelper === run.keyCommand);
t('no Claude Code budget (Chief prices OpenRouter turns itself)', !w.some((a) => a.startsWith('--max-budget-usd')));
t('a model id with a slash is passed as is', w.includes('--model=google/gemini-4-neon'));
t('Chief’s rules judge permissions', after('--permission-mode') === 'acceptEdits');
const env = hostedEnv({ model: 'google/gemini-4-neon', hosted: run });
t('env: OpenRouter’s address, no Anthropic key, the key not in it', env.ANTHROPIC_BASE_URL === 'https://openrouter.ai/api' && !('ANTHROPIC_API_KEY' in env) && !Object.values(env).includes(KEY));

// ---- testing a key before it's saved
const test = hostedTestCommand('google/gemini-4-neon', { baseUrl: run.baseUrl }, 'new-key-0123456789abcdef');
const helper = JSON.parse(test.args[test.args.indexOf('--settings') + 1]).apiKeyHelper;
t('model test: no tools at all, bare', test.args[test.args.indexOf('--tools') + 1] === '' && test.args.includes('--bare'));
t('model test: the helper prints the key being tried', execFileSync('/bin/sh', ['-c', helper], { encoding: 'utf8', env: test.env }) === 'new-key-0123456789abcdef');
t('model test: Chief’s own Anthropic key removed', !('ANTHROPIC_API_KEY' in test.env));

// ---- health and the model picker
const h = openrouterHealth(true, ms, true, '');
t('health: ready, with the list', h.loggedIn && h.catalog?.length === 3 && h.version === '3 models');
t('health: not ready without a key', !openrouterHealth(false, ms, true, '').loggedIn);
const health: any = { openrouter: h };
const prefs = emptyModelPrefs();
t('every OpenRouter model starts off (each one costs credit)', catalog('openrouter', prefs, health).every((m) => !m.defaultOn) && enabledModels('openrouter', prefs, health).length === 0);
t('prices travel with the model list', catalog('openrouter', prefs, health)[0].price?.out === 2.5e-6);
state.health = { ...state.health, openrouter: h } as any;
state.settings.models = { ...emptyModelPrefs(), openrouter: { on: { 'moonshotai/kimi-k3:free': true, 'z-ai/glm-5.3': true }, added: [] } };
state.settings.openrouterModel = '';
t('default model: the first switched on', hostedModel('openrouter') === 'moonshotai/kimi-k3:free', hostedModel('openrouter'));
state.settings.openrouterModel = 'z-ai/glm-5.3';
t('default model: the one chosen', hostedModel('openrouter') === 'z-ai/glm-5.3');
state.settings.openrouterModel = 'google/gemini-4-neon';
t('a chosen model that’s switched off isn’t used', hostedModel('openrouter') === 'moonshotai/kimi-k3:free');

// ---- never a fallback
const ok = { installed: true, loggedIn: true, version: '', detail: '' };
const out = { until: Date.now() + 3600e3, since: Date.now(), message: '', known: true };
const f = (label: string, s: { fallback: string; limits?: any; paused?: any; health?: any }, agent: any, from: string, want: any) => {
  state.health = s.health ?? ({ claude: ok, codex: ok, local: ok, openrouter: h } as any);
  state.settings.fallback = s.fallback as any;
  state.settings.paused = s.paused ?? {};
  state.limits = s.limits ?? {};
  const got = fallbackFor(agent, from as any);
  t(label, got === want, got);
};
f('Claude and Codex out, fallback any: local, not OpenRouter', { fallback: 'any', limits: { claude: out, codex: out } }, { role: 'worker' }, 'claude', 'local');
f('…and with local out too: waits (no spending)', { fallback: 'any', limits: { claude: out, codex: out, local: out } }, { role: 'worker' }, 'claude', null);
f('Chief itself, everything else out: still not OpenRouter', { fallback: 'any', limits: { claude: out, codex: out, local: out } }, { role: 'pm' }, 'local', null);
f('Chief, everything else paused: OpenRouter takes over', { fallback: 'cloud', paused: { claude: true, codex: true, local: true } }, { role: 'pm' }, 'claude', 'openrouter');
f('a worker, Claude and Codex paused, local out: OpenRouter', { fallback: 'cloud', paused: { claude: true, codex: true }, limits: { local: out } }, { role: 'worker' }, 'claude', 'openrouter');
f('paused, but local is free: local first', { fallback: 'cloud', paused: { claude: true, codex: true } }, { role: 'pm' }, 'claude', 'local');
f('OpenRouter paused too: waits', { fallback: 'cloud', paused: { claude: true, codex: true, local: true, openrouter: true } }, { role: 'pm' }, 'claude', null);
f(
  'OpenRouter with no key: waits',
  { fallback: 'cloud', paused: { claude: true, codex: true, local: true }, health: { claude: ok, codex: ok, local: ok, openrouter: { ...h, loggedIn: false } } },
  { role: 'pm' },
  'claude',
  null,
);
f(
  'OpenRouter with no model switched on: waits',
  { fallback: 'cloud', paused: { claude: true, codex: true, local: true }, health: { claude: ok, codex: ok, local: ok, openrouter: ok } },
  { role: 'pm' },
  'claude',
  null,
);
f('a worker on OpenRouter that runs out waits', { fallback: 'any', limits: { openrouter: out } }, { role: 'worker' }, 'openrouter', null);
f('Chief on OpenRouter that runs out moves to Claude', { fallback: 'cloud', limits: { openrouter: out } }, { role: 'pm' }, 'openrouter', 'claude');

// ---- what Chief is told
state.limits = {};
state.settings.paused = {};
state.health = { claude: ok, codex: ok, local: ok, openrouter: h } as any;
const { snapshot } = await import('./prompts.ts');
const snap = snapshot(state);
t('Chief is told OpenRouter spends credit, and how much is left', /openrouter ready \(PAY PER USE/.test(snap) && snap.includes('$8.50 credit left'), snap.match(/openrouter [^;]*/)?.[0]);
t('Chief sees prices with the models switched on', /openrouter \[moonshotai\/kimi-k3:free = Kimi K3 \(free\) \(Free · 262k context\)/.test(snap));

// ---- removing it
removeOpenRouter();
t('removed: no key, no file, app told', !hasOpenRouter() && !fs.existsSync(file) && state.openrouter === null);
threw = '';
try {
  openrouterRun();
} catch (e: any) {
  threw = e.message;
}
t('removed: runs refused with a reason, pointing to AI accounts', /Settings › AI accounts/.test(threw), threw);

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
