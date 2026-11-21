// Run with: npx tsx server/upgrade.test.ts
// Coding plans were removed in 0.1.3. A 0.1.2 install that used one must still start cleanly: its
// choices go back to Claude, and the plan's key is forgotten.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-upgrade-test-'));
process.env.CHIEF_HOME = home;

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const now = Date.now();
fs.writeFileSync(
  path.join(home, 'state.json'),
  JSON.stringify({
    settings: {
      pmProvider: 'plan',
      defaultWorkerProvider: 'plan',
      planModel: 'glm-5.3',
      openrouterModel: 'moonshotai/kimi-k3:free',
      paused: { plan: true, local: true },
      models: { claude: { on: {}, added: [] }, plan: { on: { 'glm-5.3': true }, added: ['glm-6'] }, openrouter: { on: { 'moonshotai/kimi-k3:free': true }, added: [] } },
    },
    limits: { plan: { until: now + 3600e3, since: now, message: 'used up', known: true } },
    agents: [{ id: 'a1', role: 'worker', name: 'GLM worker', provider: 'plan', status: 'done', costUsd: 0, tokensIn: 0, tokensOut: 0, toolCalls: 0, createdAt: now, updatedAt: now }],
  }),
);
// The plan's key file from 0.1.2 (the tests keep keys in files, not the Keychain).
fs.writeFileSync(path.join(home, 'plan.json'), JSON.stringify({ id: 'zai', key: 'old-plan-key-0123456789' }), { mode: 0o600 });

const { state } = await import('./store.ts');
const s = state.settings as any;
t('Chief and agents that ran on the plan run on Claude', s.pmProvider === 'claude' && s.defaultWorkerProvider === 'claude', [s.pmProvider, s.defaultWorkerProvider]);
t('the plan’s model setting is gone', !('planModel' in s));
t('its pause and usage limit are gone; others kept', !('plan' in s.paused) && s.paused.local === true && !('plan' in state.limits));
t('its model choices are dropped; OpenRouter’s kept', !('plan' in s.models) && s.models.openrouter.on['moonshotai/kimi-k3:free'] === true);
t('OpenRouter’s default model is kept', s.openrouterModel === 'moonshotai/kimi-k3:free');
t('an agent that ran on the plan is now a Claude agent', state.agents[0].provider === 'claude');
t('nothing reports a plan any more', !('plan' in state.health) && !('plan' in (state as any)));

const { forgetOldPlanKey } = await import('./openrouter.ts');
forgetOldPlanKey();
t('the plan’s old key file is removed', !fs.existsSync(path.join(home, 'plan.json')));
forgetOldPlanKey();
t('and doing it again is harmless', !fs.existsSync(path.join(home, 'plan.json')));

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
