// Run with: npx tsx server/plans.test.ts
// Coding plans: how Claude Code is started for one, where the key lives, and where work goes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-plans-test-'));
// Keys Chief itself was started with must never reach a plan's server.
process.env.ANTHROPIC_API_KEY = 'sk-ant-users-own-key';
process.env.ANTHROPIC_AUTH_TOKEN = 'users-own-token';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const { CODING_PLANS, planById } = await import('../shared/plans.ts');
const { claudeArgs, hostedEnv, planHealth, hostedTestCommand } = await import('./providers.ts');
const { state, HOME } = await import('./store.ts');
const { cleanKey, currentPlan, planRun, publishPlan, removePlan, savePlan } = await import('./plans.ts');
const { fallbackFor } = await import('./limits.ts');
const { catalog, cleanModelPrefs, emptyModelPrefs, resetOffDefaults } = await import('../shared/models.ts');
const { validModelId } = await import('../shared/models.ts');

// ---- the presets
t(
  'every preset has an https address, a site and models',
  CODING_PLANS.every((p) => /^https:\/\/[^\s]+[^/]$/.test(p.baseUrl) && p.site.startsWith('https://') && p.models.length > 0),
);
t('preset ids are unique', new Set(CODING_PLANS.map((p) => p.id)).size === CODING_PLANS.length);
t(
  'every preset model id is one Chief accepts',
  CODING_PLANS.every((p) => p.models.every((m) => validModelId(m.id))),
);
t('unknown plan id', planById('nope') === undefined);

// ---- the key
let threw = '';
try {
  cleanKey('  short ');
} catch (e: any) {
  threw = e.message;
}
t('a key that is too short is refused', !!threw, threw);
try {
  threw = '';
  cleanKey('abc def ghi jkl mno pqr');
} catch (e: any) {
  threw = e.message;
}
t('a key with spaces is refused', !!threw);
t('a pasted key is trimmed', cleanKey('  0123456789abcdef.XYZ  ') === '0123456789abcdef.XYZ');

t('no plan at first', !currentPlan() && (publishPlan(), state.plan === null));
const KEY = 'zai-test-key-0123456789.abcdWXYZ';
savePlan('zai', KEY);
t('saved plan is the current one', currentPlan()?.id === 'zai');
t('the app sees only the end of the key', state.plan?.id === 'zai' && state.plan.key === 'ending …WXYZ' && !JSON.stringify(state.plan).includes(KEY), state.plan);
const file = path.join(HOME, 'plan.json');
t('plan.json is readable only by the user', (fs.statSync(file).mode & 0o777) === 0o600);
const run = planRun();
t('a run gets the plan’s address', run.baseUrl === 'https://api.z.ai/api/anthropic');
// The tests keep secrets in files (no Keychain); the command must print exactly the key.
const printed = execFileSync('/bin/sh', ['-c', run.keyCommand], { encoding: 'utf8' });
t('the key command prints the key (and only the key)', printed === KEY, printed.length);
t('the key command never contains the key', !run.keyCommand.includes(KEY));

// ---- how Claude Code is started
const base = {
  provider: 'plan' as const,
  prompt: 'p',
  systemPrompt: 'CHIEF-SYSTEM',
  cwd: '/tmp',
  sessionId: '00000000-0000-0000-0000-000000000000',
  resume: false,
  autonomy: 'auto' as const,
  onEvent: () => {},
};
const gate = { gateUrl: 'http://127.0.0.1:1/gate', hookCommand: 'hook' };
const w = claudeArgs({ ...base, role: 'worker', model: 'glm-5.3', hosted: run, gate, maxBudgetUsd: 5, webMcpUrl: 'http://127.0.0.1:1/web' });
const after = (flag: string, a = w) => a[a.indexOf(flag) + 1];
t('worker: bare, so the Claude login is never read', w.includes('--bare'));
t('worker: key comes from apiKeyHelper', JSON.parse(after('--settings')).apiKeyHelper === run.keyCommand);
t('worker: only one --settings (no hook settings under --bare)', w.filter((a) => a === '--settings').length === 1);
t('worker: Claude Code’s own prompt kept, Chief’s appended', after('--append-system-prompt') === 'CHIEF-SYSTEM' && !w.includes('--system-prompt'));
t('worker: no dollar budget (Anthropic prices mean nothing here)', !w.some((a) => a.startsWith('--max-budget-usd')));
t('worker: plain tools, no Anthropic web tools', after('--tools') === 'Bash,Read,Write,Edit,Glob,Grep');
t('worker: Chief’s web search instead', JSON.parse(after('--mcp-config')).mcpServers.web?.url === 'http://127.0.0.1:1/web' && w.includes('--strict-mcp-config'));
t('worker: Chief’s rules judge permissions (not auto mode)', after('--permission-mode') === 'acceptEdits');
t('worker: key files can’t be read', after('--disallowedTools').includes('Read(**/.env)'));
t('worker: model passed', w.includes('--model=glm-5.3'));
const pm = claudeArgs({ ...base, role: 'pm', model: 'glm-5.3', hosted: run, mcpUrl: 'http://127.0.0.1:1/mcp' });
t('Chief on the plan: bare, read-only tools, its own tools only', pm.includes('--bare') && after('--tools', pm) === 'Read,Glob,Grep' && JSON.parse(after('--mcp-config', pm)).mcpServers.chief);
threw = '';
try {
  claudeArgs({ ...base, role: 'worker' });
} catch (e: any) {
  threw = e.message;
}
t('no plan given: refuses to start', !!threw, threw);

// ---- the environment
const env = hostedEnv({ model: 'glm-5.3', hosted: run });
t('env: the plan’s address', env.ANTHROPIC_BASE_URL === 'https://api.z.ai/api/anthropic');
t('env: Chief’s own Anthropic key and token removed', !('ANTHROPIC_API_KEY' in env) && !('ANTHROPIC_AUTH_TOKEN' in env));
t('env: the plan key is not in it', !Object.values(env).includes(KEY));
t('env: background calls use the plan’s model', env.ANTHROPIC_SMALL_FAST_MODEL === 'glm-5.3' && env.ANTHROPIC_DEFAULT_HAIKU_MODEL === 'glm-5.3');

// ---- testing a key before it's saved
const test = hostedTestCommand('glm-5.3', { baseUrl: run.baseUrl }, 'new-key-0123456789abcdef');
const helper = JSON.parse(test.args[test.args.indexOf('--settings') + 1]).apiKeyHelper;
t('key test: no tools at all', test.args[test.args.indexOf('--tools') + 1] === '' && test.args.includes('--bare'));
t('key test: the helper prints the new key', execFileSync('/bin/sh', ['-c', helper], { encoding: 'utf8', env: test.env }) === 'new-key-0123456789abcdef');
t('key test: Chief’s own key removed here too', !('ANTHROPIC_API_KEY' in test.env));

// ---- health and models
const h = planHealth(planById('zai'), true, '');
t('health: ready with a plan', h.installed && h.loggedIn && h.version === 'Z.ai GLM Coding Plan' && h.catalog?.length === 2);
t('health: not ready without one', !planHealth(undefined, true, '').loggedIn);
t('health: not ready if Claude Code is too old', !planHealth(planById('zai'), true, 'too old').loggedIn);
const health: any = { claude: h, codex: h, local: h, plan: h };
t(
  'catalog: the plan’s models, all on',
  catalog('plan', emptyModelPrefs(), health)
    .map((m) => `${m.id}:${m.defaultOn}`)
    .join() === 'glm-5.3:true,glm-5.3-flash:true',
);
const prefs = cleanModelPrefs({ plan: { on: { 'glm-5.3-flash': false }, added: ['glm-6'] } }, emptyModelPrefs());
t('model choices for the plan are saved', prefs.plan.on['glm-5.3-flash'] === false && prefs.plan.added.join() === 'glm-6');
const st: any = { ...state.settings, models: prefs, planModel: 'glm-5.3-flash', pmProvider: 'claude', pmModel: '' };
resetOffDefaults(st, health);
t('a plan model switched off stops being the default', st.planModel === '');

// ---- where work goes when something runs out
const ok = { installed: true, loggedIn: true, version: '', detail: '' };
const pmAgent = { role: 'pm' } as any;
const worker = { role: 'worker' } as any;
const f = (label: string, s: { paused?: any; fallback: string; limits?: any; health?: any }, agent: any, from: string, want: any) => {
  state.health = s.health ?? ({ claude: ok, codex: ok, local: ok, plan: ok } as any);
  state.settings.paused = s.paused ?? {};
  state.settings.fallback = s.fallback as any;
  state.limits = s.limits ?? {};
  const got = fallbackFor(agent, from as any);
  t(label, got === want, got);
};
const out = { until: Date.now() + 3600e3, since: Date.now(), message: '', known: true };
f('Claude out, fallback cloud: Codex', { fallback: 'cloud', limits: { claude: out } }, worker, 'claude', 'codex');
f('Claude and Codex out, fallback cloud: waits', { fallback: 'cloud', limits: { claude: out, codex: out } }, worker, 'claude', null);
f('Claude and Codex out, fallback any: the plan before local', { fallback: 'any', limits: { claude: out, codex: out } }, worker, 'claude', 'plan');
f('…and local when the plan is out too', { fallback: 'any', limits: { claude: out, codex: out, plan: out } }, worker, 'claude', 'local');
f(
  'no plan set up: straight to local',
  { fallback: 'any', limits: { claude: out, codex: out }, health: { claude: ok, codex: ok, local: ok, plan: { ...ok, loggedIn: false } } },
  worker,
  'claude',
  'local',
);
f('Claude and Codex paused by the user: the plan', { fallback: 'cloud', paused: { claude: true, codex: true } }, worker, 'claude', 'plan');
f('a worker on the plan waits when it runs out', { fallback: 'any', limits: { plan: out } }, worker, 'plan', null);
f('Chief on the plan moves to Claude', { fallback: 'cloud', limits: { plan: out } }, pmAgent, 'plan', 'claude');
f('Chief on the plan, Claude and Codex out: local', { fallback: 'cloud', limits: { plan: out, claude: out, codex: out } }, pmAgent, 'plan', 'local');
f('Chief on local, local out: Claude', { fallback: 'cloud', limits: { local: out } }, pmAgent, 'local', 'claude');
f('Chief on local, Claude and Codex out too: the plan', { fallback: 'cloud', limits: { local: out, claude: out, codex: out } }, pmAgent, 'local', 'plan');

// ---- what Chief is told
state.health = { claude: ok, codex: ok, local: ok, plan: h } as any;
state.limits = {};
state.settings.paused = {};
const { snapshot } = await import('./prompts.ts');
const snap = snapshot(state);
t('Chief’s status names the plan and its models', /plan ready \(Z\.ai GLM Coding Plan/.test(snap) && /plan \[glm-5\.3/.test(snap));

// ---- removing it
removePlan();
t('removed: no plan, file gone, app told', !currentPlan() && !fs.existsSync(file) && state.plan === null);
threw = '';
try {
  planRun();
} catch (e: any) {
  threw = e.message;
}
t('removed: a run is refused with a reason', /Settings › Models/.test(threw), threw);
t('state.json never holds the key', !fs.existsSync(path.join(HOME, 'state.json')) || !fs.readFileSync(path.join(HOME, 'state.json'), 'utf8').includes(KEY));

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
