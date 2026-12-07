// Run with: npm test
// The sidebar's status lines, and the one line for the AI gateways (OpenRouter, Stav).
export {};
let fails = 0;
const ok = (label: string, cond: boolean, got?: unknown) => {
  if (!cond) fails++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${cond ? '' : `  — got ${JSON.stringify(got)}`}`);
};

const { gatewayStatus, gatewaysInUse, providerStatus } = await import('../shared/sidebarStatus.ts');

const ready = { installed: true, loggedIn: true, version: '', detail: 'Key saved' };
const noKey = { installed: true, loggedIn: false, version: '', detail: 'Not set up' };
const app = (o: any = {}): any => ({
  health: { claude: ready, codex: ready, local: ready, openrouter: noKey, stav: noKey, ...o.health },
  limits: {},
  settings: { paused: {}, usageReserve: 90, ...o.settings },
  usage: {},
  openrouter: null,
  stav: null,
  ...o.app,
});
const key = (o: any = {}) => ({ key: 'ending …abcd', usage: 0, limit: null, remaining: null, ...o });

ok('no gateway with a key: no gateway line', gatewayStatus(app()) === null);
ok('Claude reads Ready', providerStatus(app(), 'claude').text === 'Ready' && providerStatus(app(), 'claude').label === 'Claude');
ok('local is named Local models', providerStatus(app(), 'local').label === 'Local models');

// One gateway: the line says AI gateways, not the provider's name.
let g = gatewayStatus(app({ health: { openrouter: ready }, app: { openrouter: key() } }));
ok('one gateway: one line called AI gateways', g?.label === 'AI gateways' && g.text === 'Ready' && g.dot === 'ok', g);
ok('…the tooltip names it', /^OpenRouter: Ready/.test(g!.title), g?.title);
ok('a gateway without a key isn’t listed', gatewaysInUse(app({ health: { openrouter: ready, stav: ready }, app: { openrouter: key() } })).join() === 'openrouter');

// Both: the line is the best of them, the tooltip lists both.
const both = { health: { openrouter: ready, stav: ready }, app: { openrouter: key(), stav: key() } };
g = gatewayStatus(app({ ...both, settings: { paused: { openrouter: true } } }));
ok('one paused, one ready: Ready', g?.text === 'Ready' && !g.paused, g);
ok('…the tooltip says which is paused', /OpenRouter: Paused/.test(g!.title) && /Stav: Ready/.test(g!.title), g?.title);
g = gatewayStatus(app({ ...both, settings: { paused: { openrouter: true, stav: true } } }));
ok('both paused: Paused, grey', g?.text === 'Paused' && g.dot === 'off' && g.paused, g);
g = gatewayStatus(app({ health: { openrouter: ready, stav: noKey }, app: { openrouter: key(), stav: key() }, settings: { paused: { openrouter: true } } }));
ok('one paused, the other not ready: says what to do next', g?.text === 'Sign in', g);

// A key with a credit limit shows how much is used; the fuller one is shown, so a warning isn't hidden.
g = gatewayStatus(app({ ...both, app: { openrouter: key({ limit: 10, remaining: 8 }), stav: key({ limit: 10, remaining: 0.5 }) } }));
ok('the fuller gateway is shown', g?.text === '95% used' && g.warn, g);

// OpenCode needs no sign-in: set up with free models is Ready, set up with none says so.
ok('OpenCode with free models reads Ready', providerStatus(app({ health: { opencode: ready } }), 'opencode').text === 'Ready');
ok('…with none, says so rather than Sign in', providerStatus(app({ health: { opencode: noKey } }), 'opencode').text === 'No models');

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
