// Run with: npx tsx server/hosted.test.ts
// Hosted providers (OpenRouter, Stav): their model lists, prices and costs, where the key lives, how
// Claude Code is started, and that work never moves there on its own.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-hosted-test-'));
process.env.ANTHROPIC_API_KEY = 'sk-ant-users-own-key';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const { parseOpenRouterModels, parseStavModels, priceNote, costOf, HOSTED } = await import('../shared/hosted.ts');
const OPENROUTER = HOSTED.openrouter;
const { claudeArgs, hostedEnv, hostedHealth, hostedTestCommand, parseClaude } = await import('./providers.ts');
const openrouterHealth = (...a: [boolean, any[], boolean, string]) => hostedHealth('openrouter', ...a);
const { state, HOME } = await import('./store.ts');
const { hosted } = await import('./hosted.ts');
const or = hosted.openrouter;
const saveOpenRouterKey = or.saveKey;
const removeOpenRouter = or.remove;
const openrouterRun = or.run;
const hasOpenRouter = or.has;
const publishOpenRouter = or.publish;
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
// Chief itself on a gateway: no web search of its own, so it gets the same read-only tools as its agents.
const webUrl = 'http://127.0.0.1:1/mcp/web-token';
const pmArgs = (o: any) => claudeArgs({ ...base, role: 'pm', mcpUrl: 'http://127.0.0.1:1/mcp', hosted: run, ...o });
const pa = pmArgs({ webMcpUrl: webUrl });
const pmAfter = (flag: string) => pa[pa.indexOf(flag) + 1];
t(
  'Chief on a gateway gets web search and page reading',
  JSON.parse(pmAfter('--mcp-config')).mcpServers.web?.url === webUrl && /mcp__web__search_web/.test(pmAfter('--allowedTools')) && /mcp__web__fetch_url/.test(pmAfter('--allowedTools')),
);
t('…and still only reads files (no Bash or Edit)', pmAfter('--tools') === 'Read');
const pl = pmArgs({ provider: 'local', hosted: undefined, localBaseUrl: 'http://localhost:1234', webMcpUrl: webUrl });
t('Chief on a local model gets them too', JSON.parse(pl[pl.indexOf('--mcp-config') + 1]).mcpServers.web?.url === webUrl);
const pc = pmArgs({ provider: 'claude', hosted: undefined, webMcpUrl: webUrl });
t('Chief on Claude keeps its own web search, not these', !pc.join(' ').includes(webUrl) && /WebSearch/.test(pc[pc.indexOf('--tools') + 1]));
const { PM_SYSTEM } = await import('./prompts.ts');
t(
  'Chief is told it can look up a quick fact itself, without the browser',
  /search_web and fetch_url on any other model/.test(PM_SYSTEM) && /don't ask the user to turn the browser on/.test(PM_SYSTEM),
);
const { describeTool } = await import('../shared/describe.ts');
const step = describeTool('mcp__web__search_web', { query: 'weather in Madrid today', count: 5 });
t('the activity list shows a search as "Search web" and its words, not raw JSON', step.label === 'Search web' && step.detail === 'weather in Madrid today', step);
t('…and reading a page as "Fetch" and its address', describeTool('mcp__web__fetch_url', { url: 'https://wttr.in/Madrid' }).detail === 'https://wttr.in/Madrid');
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
t('a chosen model without a price isn’t used, even switched on', hostedModel('openrouter') === 'moonshotai/kimi-k3:free', hostedModel('openrouter'));
state.settings.openrouterModel = 'google/gemini-4-neon';
t('a chosen model that’s switched off isn’t used', hostedModel('openrouter') === 'moonshotai/kimi-k3:free');
state.settings.models.openrouter.on['google/gemini-4-neon'] = true;
t('default model: the one chosen', hostedModel('openrouter') === 'google/gemini-4-neon');
delete state.settings.models.openrouter.on['google/gemini-4-neon'];
state.settings.openrouterModel = '';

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

// ---- Stav: the second hosted provider, on the same code
const stavList = {
  data: [
    {
      id: 'zai-org/glm-5-2',
      name: 'GLM-5.2',
      context_length: 200000,
      pricing: { currency: 'USD', prompt: '0.0000006', completion: '0.0000022', input_cache_read: '0.00000011' },
      stav_capabilities: { tool_use: true },
      stav_surfaces: ['chat', 'messages', 'responses'],
    },
    { id: 'no/tools', name: 'No tools', pricing: { currency: 'USD', prompt: '0', completion: '0' }, stav_capabilities: { tool_use: false }, stav_surfaces: ['chat', 'messages'] },
    { id: 'no/messages', name: 'Chat only', pricing: { currency: 'USD', prompt: '0', completion: '0' }, stav_capabilities: { tool_use: true }, stav_surfaces: ['chat'] },
    { id: 'in/euros', name: 'EUR workspace', pricing: { currency: 'EUR', prompt: '0.000001', completion: '0.000002' }, stav_capabilities: { tool_use: true }, stav_surfaces: ['messages'] },
    { id: 'auto', name: 'Auto', pricing: null, stav_capabilities: { tool_use: true }, stav_surfaces: ['chat', 'messages'] },
    { id: '@acme/support', name: 'Router', pricing: null, stav_capabilities: { tool_use: true }, stav_surfaces: ['messages'] },
  ],
};
const sm = parseStavModels(stavList);
t(
  'Stav: only priced (USD) tool-using models on the Messages API',
  sm.map((m) => m.id).join() === 'zai-org/glm-5-2',
  sm.map((m) => m.id),
);
t('Stav: price and context in the note', sm[0].price?.in === 6e-7 && sm[0].price?.cacheRead === 1.1e-7 && sm[0].note === '$0.60 in / $2.20 out per million tokens · 200k context', sm[0].note);
t('Stav: a broken list gives nothing', parseStavModels({ nope: 1 }).length === 0);
const credit = HOSTED.stav.parseCredit({ data: { usage: 3.4, limit: 50, limit_remaining: 46.6, stav_currency: 'USD' } });
t('Stav: the key’s cap and spend', credit.limit === 50 && credit.remaining === 46.6 && credit.usage === 3.4 && credit.free === false, credit);
const nok = HOSTED.stav.parseCredit({ data: { usage: 0.9, limit: 4.5, limit_remaining: 3.6, stav_currency: 'USD', stav_billing: { currency: 'NOK', usage: 10, limit: 50, limit_remaining: 40 } } });
t('Stav: a NOK workspace works, in dollars, marked as converted', nok.limit === 4.5 && nok.remaining === 3.6 && nok.billedIn === 'NOK', nok);
t('Stav: a USD workspace is not marked as converted', credit.billedIn === undefined);
t('Stav: no cap means no limit', HOSTED.stav.parseCredit({ data: { usage: 1, limit: null, limit_remaining: null, stav_currency: 'USD' } }).limit === null);
let eur = '';
try {
  HOSTED.stav.parseCredit({ data: { usage: 0, stav_currency: 'EUR' } });
} catch (e: any) {
  eur = e.message;
}
t('Stav: a key that pays in another currency is refused, with why', /US dollars/.test(eur) && /EUR/.test(eur), eur);

const stav = hosted.stav;
const SKEY = 'sk_stav_live_test0123456789abcdefSTAV';
await stav.saveKey(` ${SKEY} `, async () => ({ usage: 0, limit: 20, remaining: 20, free: false, checkedAt: Date.now() }));
t('Stav: its own key file, next to OpenRouter’s', stav.has() && fs.existsSync(path.join(HOME, 'stav.json')) && (fs.statSync(path.join(HOME, 'stav.json')).mode & 0o777) === 0o600);
t('Stav: the app sees the key’s end and its credit, never the key', state.stav?.key === 'ending …STAV' && state.stav.limit === 20 && !JSON.stringify(state).includes(SKEY), state.stav);
t('Stav: runs go to api.stav.ai', stav.run().baseUrl === 'https://api.stav.ai');
if (process.platform === 'darwin') t('Stav: the key command prints exactly the key', execFileSync('/bin/sh', ['-c', stav.run().keyCommand], { encoding: 'utf8' }) === SKEY);

// The model list is the key's workspace's: it is asked for with the key.
const realFetch = globalThis.fetch;
let asked = null as { url: string; auth?: string } | null;
globalThis.fetch = (async (url: any, init: any) => {
  asked = { url: String(url), auth: init?.headers?.Authorization };
  return new Response(JSON.stringify(stavList), { status: 200 });
}) as typeof fetch;
const n = await stav.refreshModels(true);
globalThis.fetch = realFetch;
t('Stav: the model list is asked for with the key', n === 1 && (asked as any)?.url === 'https://api.stav.ai/v1/models?currency=USD' && (asked as any)?.auth === `Bearer ${SKEY}`, asked);
t('Stav: turns are priced from its own list', stav.priceOf('zai-org/glm-5-2')?.out === 2.2e-6 && stav.priceOf('google/gemini-4-neon') === undefined);
const sEnv = hostedEnv({ model: 'zai-org/glm-5-2', hosted: stav.run() });
t('Stav env: its address, no Anthropic key, the key not in it', sEnv.ANTHROPIC_BASE_URL === 'https://api.stav.ai' && !('ANTHROPIC_API_KEY' in sEnv) && !Object.values(sEnv).includes(SKEY));

const sh = hostedHealth('stav', true, sm, true, '');
t('Stav health: ready, with the list', sh.loggedIn && sh.version === '1 models');
t('Stav health: says it runs through Claude Code', /Stav models/.test(hostedHealth('stav', false, [], false, '').detail));
state.health = { ...state.health, stav: sh } as any;
t('every Stav model starts off (each one costs credit)', enabledModels('stav', emptyModelPrefs(), { stav: sh } as any).length === 0);
state.settings.models = { ...emptyModelPrefs(), stav: { on: { 'zai-org/glm-5-2': true }, added: [] } };
state.settings.stavModel = '';
t('Stav default model: the first switched on', hostedModel('stav') === 'zai-org/glm-5-2', hostedModel('stav'));

// A paid model needs a price from the provider's list, or no cost limit could stop it.
const { hostedProblem } = await import('./hosted.ts');
t('a listed, priced Stav model can run', hostedProblem('stav', 'zai-org/glm-5-2') === '');
const unpriced = hostedProblem('stav', 'vendor/typed-in-by-hand');
t('a model not in the list can’t: no price, so no cost limit', /no price for vendor\/typed-in-by-hand/.test(unpriced) && /cost limits/.test(unpriced), unpriced);
t('with no model switched on, it says so', /No Stav model is switched on/.test(hostedProblem('stav', '')));
t('a provider without a key says to add one', /isn’t set up/.test(hostedProblem('openrouter', 'any/model')));
const handAdded = { ...emptyModelPrefs(), stav: { on: { 'vendor/typed-in-by-hand': true }, added: ['vendor/typed-in-by-hand'] } };
t('a model added by hand isn’t offered for a paid provider', !catalog('stav', handAdded, { stav: sh } as any).some((m) => m.id === 'vendor/typed-in-by-hand'));
t(
  '…nor picked as its default',
  (() => {
    const was = state.settings.models;
    state.settings.models = { ...handAdded, stav: { ...handAdded.stav, on: { ...handAdded.stav.on, 'zai-org/glm-5-2': true } } };
    const m = hostedModel('stav');
    state.settings.models = was;
    return m === 'zai-org/glm-5-2';
  })(),
);
t(
  'a listed model without a price isn’t offered either',
  !catalog('openrouter', emptyModelPrefs(), {
    openrouter: {
      catalog: [
        { id: 'a/priced', label: 'a', price: { in: 1e-6, out: 1e-6 } },
        { id: 'b/unpriced', label: 'b' },
      ],
    },
  } as any).some((m) => m.id === 'b/unpriced'),
);
t(
  '…while Claude still takes models added by hand',
  catalog('claude', { ...emptyModelPrefs(), claude: { on: {}, added: ['claude-new-1'] } }, {} as any).some((m) => m.id === 'claude-new-1'),
);

// Never a fallback either, and only after OpenRouter when every other one is paused.
f('Stav is not where a usage limit moves work', { fallback: 'any', limits: { claude: out, codex: out, local: out } }, { role: 'worker' }, 'claude', null);
f(
  'everything paused, OpenRouter not set up: Stav takes over',
  { fallback: 'cloud', paused: { claude: true, codex: true, local: true }, health: { claude: ok, codex: ok, local: ok, openrouter: { ...h, loggedIn: false }, stav: sh } },
  { role: 'pm' },
  'claude',
  'stav',
);
f('Chief on Stav that runs out moves to Claude', { fallback: 'cloud', limits: { stav: out } }, { role: 'pm' }, 'stav', 'claude');

state.limits = {};
state.settings.paused = {};
state.health = { claude: ok, codex: ok, local: ok, openrouter: h, stav: sh } as any;
const snap2 = snapshot(state);
t(
  'Chief is told Stav spends credit, and how much is left',
  /stav ready \(PAY PER USE/.test(snap2) && snap2.includes('$20.00 credit left') && snap2.includes('asks for Stav'),
  snap2.match(/stav [^;]*/)?.[0],
);

stav.remove();
t('Stav removed: no key, no file, no list, app told', !stav.has() && !fs.existsSync(path.join(HOME, 'stav.json')) && state.stav === null && stav.models().length === 0);

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
