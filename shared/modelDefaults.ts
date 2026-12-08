// Settings › Models › Defaults, in words: which providers can run Chief and its agents, what each
// one costs, which model each would use, and one summary of what happens with the current choice.
// The screen itself is src/ModelDefaults.tsx; this part is shared so it can be tested.
import type { AppState, RealProvider, Settings } from './types';
import { ACP_MODEL_SETTING, HOSTED_MODEL_SETTING, PROVIDER_LABEL, enabledModels, modelState } from './models';
import { ACP_IDS, isAcpId } from './acp';
import { HOSTED_IDS, isHostedId } from './hosted';
import { providerStatus } from './sidebarStatus';

export type Role = 'pm' | 'worker';
type App = Pick<AppState, 'health' | 'limits' | 'settings' | 'usage' | 'openrouter' | 'stav'>;

export const NAME: Record<RealProvider, string> = { ...PROVIDER_LABEL, local: 'Local model', opencode: 'OpenCode free models', cline: 'Cline free models' };

/** What running on it costs, in a few words. */
export const COST: Record<RealProvider, string> = {
  claude: 'Your Claude subscription',
  codex: 'Your ChatGPT subscription',
  local: 'Free, stays on this Mac',
  openrouter: 'Pay per use from your credit',
  stav: 'Pay per use from your credit',
  opencode: 'Free, weaker',
  cline: 'Free with a Cline account, weaker',
};

/** The providers offered for Chief or for agents. A pay-per-use one only once it has a key (or while
 *  something points at it); ACP agents (OpenCode, Cline) only for agents, once they're set up. */
export function choices(app: App, s: Settings, role: Role): RealProvider[] {
  const uses = (p: RealProvider) => s.pmProvider === p || s.defaultWorkerProvider === p;
  const list: RealProvider[] = ['claude', 'codex', 'local', ...HOSTED_IDS.filter((id) => !!app[id] || uses(id))];
  if (role === 'worker') for (const id of ACP_IDS) if (app.health[id]?.installed || s.defaultWorkerProvider === id) list.push(id);
  return list;
}

/** The setting that holds the model a provider uses, for Chief or for agents. Local and pay-per-use
 *  providers have one model for both. Null: none to choose. */
export function modelSetting(p: RealProvider, role: Role): keyof Settings | null {
  if (p === 'local') return 'localModel';
  if (isHostedId(p)) return HOSTED_MODEL_SETTING[p];
  if (isAcpId(p)) return role === 'worker' ? ACP_MODEL_SETTING[p] : null;
  if (role === 'pm') return p === 'claude' || p === 'codex' ? 'pmModel' : null;
  return p === 'claude' ? 'claudeWorkerModel' : p === 'codex' ? 'codexWorkerModel' : null;
}

/** The local model Auto means: the loaded one, else the one used last, else the first (only models
 *  switched on). Same rule as the server. */
export function autoLocalModel(app: Pick<AppState, 'health'>, s: Settings): string {
  const lh = app.health.local;
  const on = (id: string) => modelState('local', id, s.models, app.health) !== 'off';
  const lm = (lh?.models ?? []).filter(on);
  return (lh?.loaded ?? []).filter(on)[0] || (s.lastLocalModel && lm.includes(s.lastLocalModel) ? s.lastLocalModel : '') || lm[0] || '';
}

/** What an empty model setting means for this provider. */
export function defaultWords(app: Pick<AppState, 'health'>, s: Settings, p: RealProvider): string {
  if (p === 'claude' || p === 'codex') return `${NAME[p]}’s default`;
  if (p === 'local') {
    const a = autoLocalModel(app, s);
    return a ? `Auto (${a})` : 'No models found';
  }
  const first = enabledModels(p, s.models, app.health)[0];
  return first ? `Auto (${first.label})` : 'No model switched on';
}

/** The model a provider will use for this role, in words. */
export function modelWords(app: Pick<AppState, 'health'>, s: Settings, p: RealProvider, role: Role): string {
  const key = modelSetting(p, role);
  const id = key ? String(s[key] ?? '') : '';
  if (!id) return defaultWords(app, s, p).replace(/^Auto \((.*)\)$/, '$1');
  return enabledModels(p, s.models, app.health).find((m) => m.id === id)?.label ?? id;
}

/** Ready, Paused, Sign in…: the same words as the sidebar, and whether it can take work now. `s`:
 *  the settings being edited, so a pause shows before it's saved. */
export function status(app: App, s: Settings, p: RealProvider) {
  const st = providerStatus({ ...app, settings: s }, p);
  return { text: st.text, usable: st.usable, paused: st.paused };
}

/** What happens with the current choices, in plain words, and what needs fixing first. */
export function summary(app: App, s: Settings): { text: string; warnings: string[] } {
  const pm = s.pmProvider as RealProvider;
  const w = s.defaultWorkerProvider as RealProvider;
  const how = (p: RealProvider) => (p === 'claude' || p === 'codex' ? `using your ${p === 'claude' ? 'Claude' : 'ChatGPT'} subscription` : COST[p][0].toLowerCase() + COST[p].slice(1));
  const text =
    `Chief plans on ${NAME[pm]} (${modelWords(app, s, pm, 'pm')}), ${how(pm)}. ` +
    (w === pm && modelWords(app, s, w, 'worker') === modelWords(app, s, pm, 'pm') ? 'New agents run there too.' : `New agents run on ${NAME[w]} (${modelWords(app, s, w, 'worker')}), ${how(w)}.`) +
    (isAcpId(w) ? ' Jobs that need email, your calendar or the browser go to another provider.' : '');
  const warnings: string[] = [];
  const ps = status(app, s, pm);
  if (!ps.usable)
    warnings.push(
      ps.paused
        ? `${NAME[pm]} is paused, so Chief runs on another ready provider meanwhile, if there is one.`
        : `${NAME[pm]} isn’t ready (${ps.text}), so Chief can’t answer until it is. Set it up in AI accounts, or choose another.`,
    );
  const ws = status(app, s, w);
  if (w !== pm && !ws.usable) warnings.push(`${NAME[w]} isn’t ready (${ws.text}), so new agents can’t start there until it is.`);
  if ((isAcpId(w) || isHostedId(w)) && !enabledModels(w, s.models, app.health).length) warnings.push(`No ${PROVIDER_LABEL[w]} model is switched on: switch one on in the list above.`);
  return { text, warnings };
}
