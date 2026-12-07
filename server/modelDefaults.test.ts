// Run with: npm test
// Settings › Models › Defaults in words (shared/modelDefaults.ts): which providers are offered for
// Chief and for agents, which setting holds each one's model, and the summary of what will happen.
export {};
let fails = 0;
const ok = (label: string, cond: boolean, got?: unknown) => {
  if (!cond) fails++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${cond ? '' : `  — got ${JSON.stringify(got)}`}`);
};

const { choices, modelSetting, modelWords, summary, defaultWords } = await import('../shared/modelDefaults.ts');
const { emptyModelPrefs } = await import('../shared/models.ts');

const ready = { installed: true, loggedIn: true, version: '', detail: '' };
const signedOut = { installed: true, loggedIn: false, version: '', detail: 'Not signed in' };
const free = [
  { id: 'opencode/deepseek-v4.1-flash-free', label: 'DeepSeek V4.1 Flash Free' },
  { id: 'opencode/big-pickle', label: 'Big Pickle' },
];
const settings = (o: any = {}): any => ({
  pmProvider: 'claude',
  defaultWorkerProvider: 'claude',
  pmModel: '',
  claudeWorkerModel: '',
  codexWorkerModel: '',
  localModel: '',
  openrouterModel: '',
  stavModel: '',
  opencodeModel: '',
  models: emptyModelPrefs(),
  paused: {},
  usageReserve: 90,
  ...o,
});
const app = (o: any = {}): any => ({
  health: { claude: ready, codex: ready, local: { ...ready, models: ['qwen3.5-9b'], loaded: ['qwen3.5-9b'] }, openrouter: signedOut, stav: signedOut, ...o.health },
  limits: {},
  usage: {},
  openrouter: null,
  stav: null,
  ...o.app,
});

// Which choices are offered.
let a = app();
let s = settings();
ok('Chief: Claude, Codex and Local', choices(a, s, 'pm').join() === 'claude,codex,local', choices(a, s, 'pm'));
ok('a pay-per-use provider only once it has a key', choices(app({ app: { openrouter: { key: 'ending …abcd' } } }), s, 'pm').includes('openrouter'));
a = app({ health: { opencode: { ...ready, catalog: free } } });
ok('OpenCode is offered for agents once it’s set up', choices(a, s, 'worker').includes('opencode'));
ok('…never for Chief itself', !choices(a, s, 'pm').includes('opencode'));
ok('not offered before it’s set up', !choices(app(), s, 'worker').includes('opencode'));

// Which setting holds the model.
ok('Chief on Claude: Chief’s own model', modelSetting('claude', 'pm') === 'pmModel');
ok('agents on Claude: the Claude agent model', modelSetting('claude', 'worker') === 'claudeWorkerModel');
ok('local: one model for Chief and agents', modelSetting('local', 'pm') === 'localModel' && modelSetting('local', 'worker') === 'localModel');
ok('OpenCode agents: the OpenCode model', modelSetting('opencode', 'worker') === 'opencodeModel');

// The model in words.
ok('no model set on Claude: Claude’s default, not “CLI default”', defaultWords(a, s, 'claude') === 'Claude’s default');
ok('OpenCode with none set: the first switched on (one that keeps nothing)', modelWords(a, s, 'opencode', 'worker') === 'DeepSeek V4.1 Flash Free', modelWords(a, s, 'opencode', 'worker'));
ok('local with none set: the loaded model', modelWords(a, s, 'local', 'worker') === 'qwen3.5-9b');

// The summary.
s = settings({ pmModel: 'sonnet', defaultWorkerProvider: 'opencode' });
let sum = summary(a, s);
ok('says where Chief runs and what it costs', /^Chief plans on Claude \(.*\), using your Claude subscription\./.test(sum.text), sum.text);
ok('…and where agents run, free', /New agents run on OpenCode free models \(DeepSeek V4\.1 Flash Free\), free, weaker\./.test(sum.text), sum.text);
ok('…and that jobs needing email or the browser go elsewhere', /email.*browser go to another provider/.test(sum.text));
ok('nothing to fix', sum.warnings.length === 0, sum.warnings);
sum = summary(a, settings());
ok('both on Claude, same model: said once', /New agents run there too\./.test(sum.text), sum.text);

sum = summary(a, settings({ pmProvider: 'local' }));
ok('Chief on the local model: free, and “Mac” keeps its capital', /Chief plans on Local model \(qwen3\.5-9b\), free, stays on this Mac\./.test(sum.text), sum.text);

// What needs fixing first.
sum = summary(app({ health: { claude: signedOut } }), settings({ defaultWorkerProvider: 'codex' }));
ok('Chief on Claude while signed out: says Chief can’t answer', /Claude isn’t ready \(Sign in\), so Chief can’t answer/.test(sum.warnings[0] ?? ''), sum.warnings);
sum = summary(app(), settings({ paused: { claude: true } }));
ok('Chief’s provider paused: says it moves meanwhile', /paused, so Chief runs on another ready provider/.test(sum.warnings[0] ?? ''), sum.warnings);
sum = summary(app({ health: { opencode: { ...ready, catalog: [] } } }), settings({ defaultWorkerProvider: 'opencode' }));
ok(
  'agents on OpenCode with no model on: says to switch one on',
  sum.warnings.some((w) => /No OpenCode model is switched on/.test(w)),
  sum.warnings,
);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
