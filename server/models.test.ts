// Run with: npx tsx server/models.test.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-models-test-'));

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const { catalog, cleanModelPrefs, emptyModelPrefs, enabledModels, modelState, resetOffDefaults } = await import('../shared/models.ts');
const { parseCodexModels } = await import('./providers.ts');
const { withModels, state } = await import('./store.ts');
const { localModel } = await import('./agents.ts');
const { callTool } = await import('./tools.ts');

// ---- Codex's list
const codexJson = JSON.stringify({
  models: [
    { slug: 'gpt-6.1-sol', display_name: 'GPT-6.1-Sol', description: 'Previous generation model for coding and everyday work.', priority: 5, visibility: 'list' },
    { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', description: 'Fast, go-to model for coding and everyday work.', priority: 1, visibility: 'list' },
    { slug: 'gpt-reserve', display_name: 'GPT-Reserve', priority: 4, visibility: 'hide' },
    { slug: 'gpt-5.6-luna', display_name: 'GPT-5.6-Luna', description: 'Legacy fast model for simpler tasks.', priority: 11, visibility: 'list' },
  ],
});
const codex = parseCodexModels(codexJson);
t(
  'codex: hidden models dropped, sorted by priority',
  codex.map((m) => m.id).join() === 'gpt-6.2-sol,gpt-6.1-sol,gpt-5.6-luna',
  codex.map((m) => m.id),
);
t('codex: names and notes kept', codex[0].label === 'GPT-6.2-Sol' && !!codex[0].note);
t('codex: bad output gives an empty list', parseCodexModels('not json').length === 0);

const health: any = {
  claude: { installed: true, loggedIn: true, version: '', detail: '' },
  codex: { installed: true, loggedIn: true, version: '', detail: '', models: codex.map((m) => m.id), catalog: codex },
  local: { installed: true, loggedIn: true, version: '', detail: '', models: ['qwen-a', 'qwen-b', 'gemma-c'], loaded: ['qwen-b'] },
};

// ---- defaults
let prefs = emptyModelPrefs();
const on = (p: any) => enabledModels(p, prefs, health).map((m) => m.id);
t('claude: newest on, older off by default', on('claude').join() === 'opus,fable[1m],sonnet,haiku', on('claude'));
t('codex: legacy and previous generation off by default', on('codex').join() === 'gpt-6.2-sol', on('codex'));
t('local: all on by default', on('local').length === 3);

// ---- migration from settings without a model list
const migrated = withModels({ pmProvider: 'claude', pmModel: 'sonnet', claudeWorkerModel: 'my-custom-claude', codexWorkerModel: 'gpt-6.1-sol', localModel: '' } as any);
t('migration: chosen Codex model kept on', modelState('codex', 'gpt-6.1-sol', migrated, health) === 'on');
t('migration: typed-in Claude id added and on', migrated.claude.added.includes('my-custom-claude') && modelState('claude', 'my-custom-claude', migrated, health) === 'on');
t('migration: saved lists are kept as they are', withModels({ models: { claude: { on: { opus: false }, added: [] } } } as any).claude.on.opus === false);

// ---- turning off, adding
prefs = { ...emptyModelPrefs(), claude: { on: { opus: false, 'claude-opus-5': true }, added: ['claude-opus-5-5'] } };
t('claude: switched off and on', !on('claude').includes('opus') && on('claude').includes('claude-opus-5'));
t('claude: added id is listed and on', on('claude').includes('claude-opus-5-5') && catalog('claude', prefs, health).find((m) => m.id === 'claude-opus-5-5')?.added === true);
t('state: unknown id', modelState('claude', 'nope', prefs, health) === 'unknown');

// ---- cleaning what a save sends
const cleaned = cleanModelPrefs({ claude: { on: { opus: false, 'bad id': true, sonnet: 'yes' }, added: ['x', 'x', 'has space', 5] } }, migrated);
t('clean: only real ids and booleans', JSON.stringify(cleaned.claude.on) === '{"opus":false}', cleaned.claude.on);
t('clean: added de-duplicated and checked', cleaned.claude.added.join() === 'x', cleaned.claude.added);
t('clean: providers not sent keep what they had', cleaned.codex === migrated.codex);

// ---- saving with a default switched off resets it
const s: any = {
  pmProvider: 'claude',
  pmModel: 'opus',
  claudeWorkerModel: 'sonnet',
  codexWorkerModel: 'gpt-5.6-luna',
  localModel: 'gemma-c',
  models: { ...emptyModelPrefs(), claude: { on: { opus: false }, added: [] }, local: { on: { 'gemma-c': false }, added: [] } },
};
resetOffDefaults(s, health);
t('reset: Chief’s model off → CLI default', s.pmModel === '');
t('reset: model still on is kept', s.claudeWorkerModel === 'sonnet');
t('reset: Codex legacy model (off by default) → default', s.codexWorkerModel === '');
t('reset: local model off → Auto', s.localModel === '');
const s2: any = { ...s, localModel: 'not-downloaded', models: emptyModelPrefs() };
resetOffDefaults(s2, health);
t('reset: a model not in the list is left alone', s2.localModel === 'not-downloaded');

// ---- automatic local choice skips models switched off
state.health = health;
state.settings.localModel = '';
state.settings.models = { ...emptyModelPrefs(), local: { on: { 'qwen-b': false }, added: [] } };
t('local auto: loaded model off → next one on', localModel() === 'qwen-a', localModel());
state.settings.models = emptyModelPrefs();
t('local auto: loaded model on → it', localModel() === 'qwen-b', localModel());

// ---- spawn_agent refuses models switched off
state.settings.models = { ...emptyModelPrefs(), claude: { on: { opus: false }, added: [] } };
const refused = async (args: any) => {
  try {
    await callTool('spawn_agent', { name: 'Test', prompt: 'x', why_model: 'test', ...args });
    return '';
  } catch (e: any) {
    return String(e.message);
  }
};
let msg = await refused({ provider: 'claude', model: 'opus' });
t('spawn: model switched off is refused, with the ones on', /isn’t switched on for Claude/.test(msg) && /sonnet/.test(msg), msg);
msg = await refused({ provider: 'codex', model: 'gpt-9-imaginary' });
t('spawn: unknown model refused when the list has some', /isn’t switched on for Codex/.test(msg), msg);

// ---- model names a command line can't mistake for an option
const { validModelId } = await import('../shared/models.ts');
t('model names: real ones pass', ['opus', 'fable[1m]', 'claude-opus-5-5', 'gpt-6.2-sol', 'qwen3.5-9b-mlx', 'lmstudio-community/Qwen3-8B-GGUF'].every(validModelId));
t('model names: a leading dash or a space is refused', !['--dangerously-skip-permissions', '-x', 'has space', ''].some(validModelId));
t('model names: an added id starting with - is dropped', cleanModelPrefs({ claude: { on: { '-x': true }, added: ['--evil', 'ok-model'] } }, emptyModelPrefs()).claude.added.join() === 'ok-model');
msg = await refused({ provider: 'claude', model: '--dangerously-skip-permissions' });
t('spawn: a model name starting with - is refused', /isn't a valid model name/.test(msg), msg);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
