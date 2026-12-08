// Which models each provider offers, and which ones the user switched on (Settings › Models).
// Used by the server (what Chief may pick) and by the Settings screen, so both agree.
import type { Provider, ProviderHealth, RealProvider, Settings } from './types.ts';
import { HOSTED_IDS, isHostedId, type HostedId } from './hosted.ts';
import { freeTerms } from './opencode.ts';
import { ACP_IDS, isAcpId, type AcpId } from './acp.ts';

export interface ModelInfo {
  id: string;
  label: string;
  /** A short description (Codex has one for each model). */
  note?: string;
  /** The user added it themselves. */
  added?: boolean;
  /** On until the user changes it. */
  defaultOn: boolean;
  /** Hosted providers: USD per token. */
  price?: { in: number; out: number; cacheRead?: number; cacheWrite?: number };
}

export type ModelPrefs = Settings['models'];

/** Claude Code has no command that lists its models, so Chief keeps this list. More can be added in Settings. */
export const CLAUDE_MODELS: ModelInfo[] = [
  { id: 'opus', label: 'Opus 5.5', note: 'Latest Opus: most capable', defaultOn: true },
  { id: 'fable[1m]', label: 'Fable 5.2', note: 'Latest Fable, 1M-token context', defaultOn: true },
  { id: 'sonnet', label: 'Sonnet 5.5', note: 'Latest Sonnet: fast and capable', defaultOn: true },
  { id: 'haiku', label: 'Haiku 5.5', note: 'Latest Haiku: fastest, cheapest', defaultOn: true },
  { id: 'claude-fable-5-1', label: 'Fable 5.1', defaultOn: false },
  { id: 'claude-opus-5', label: 'Opus 5', defaultOn: false },
  { id: 'claude-sonnet-5', label: 'Sonnet 5', defaultOn: false },
  { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', defaultOn: false },
];

/** Each provider's name, the one list of them. A screen that words one differently ("the local
 *  model") spreads this and overrides only that one, so a new provider is named here once. */
export const PROVIDER_LABEL: Record<Provider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  local: 'Local',
  openrouter: 'OpenRouter',
  stav: 'Stav',
  opencode: 'OpenCode',
  cline: 'Cline',
  mock: 'Demo',
};
export const ALL_PROVIDERS: RealProvider[] = ['claude', 'codex', 'local', ...HOSTED_IDS, ...ACP_IDS];

/** The Settings field that holds each hosted provider's chosen model. */
export const HOSTED_MODEL_SETTING: Record<HostedId, 'openrouterModel' | 'stavModel'> = { openrouter: 'openrouterModel', stav: 'stavModel' };
/** The Settings field that holds each ACP agent's chosen model. */
export const ACP_MODEL_SETTING: Record<AcpId, 'opencodeModel' | 'clineModel'> = { opencode: 'opencodeModel', cline: 'clineModel' };

/** A model id that's safe to hand a command line: no spaces, and not starting with "-", which a CLI
 *  would read as an option of its own. */
export const validModelId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/@\[\]+-]{0,119}$/.test(id);

export const emptyModelPrefs = (): ModelPrefs => ({
  claude: { on: {}, added: [] },
  codex: { on: {}, added: [] },
  local: { on: {}, added: [] },
  ...(Object.fromEntries([...HOSTED_IDS, ...ACP_IDS].map((p) => [p, { on: {}, added: [] }])) as Record<HostedId | AcpId, { on: {}; added: [] }>),
});

const OLD = /legacy|previous generation/i;

/** Every model a provider offers: built in or reported by the provider, plus the ones the user added. */
export function catalog(p: RealProvider, prefs: ModelPrefs | undefined, health: Partial<Record<RealProvider, ProviderHealth>>): ModelInfo[] {
  const h = health[p];
  const base: ModelInfo[] =
    p === 'claude'
      ? CLAUDE_MODELS
      : p === 'codex'
        ? (h?.catalog ?? []).map((m) => ({ ...m, defaultOn: !OLD.test(m.note ?? '') }))
        : isAcpId(p)
          ? // Free models: on only when their provider is known to keep nothing you send (OpenCode
            // says which; Cline doesn't), until the user decides.
            (h?.catalog ?? []).map((m) => ({ ...m, defaultOn: p === 'opencode' && freeTerms(m.id).keepsNothing }))
          : isHostedId(p)
            ? // Many models, each costing credit: the user switches on the ones they want. Only priced
              // ones: Chief counts what each turn costs from the price.
              (h?.catalog ?? []).filter((m) => m.price).map((m) => ({ ...m, defaultOn: false }))
            : (h?.models ?? []).map((id) => ({ id, label: id, note: h?.loaded?.includes(id) ? 'Loaded now' : undefined, defaultOn: true }));
  const seen = new Set(base.map((m) => m.id));
  // Paid models only from the provider's list, which is where their prices come from: one typed in
  // by hand would cost money Chief can't count.
  const added = isHostedId(p) || isAcpId(p) ? [] : (prefs?.[p]?.added ?? []).filter((id) => !seen.has(id)).map((id) => ({ id, label: id, added: true, defaultOn: true }));
  return [...base, ...added];
}

export const isOn = (p: RealProvider, m: ModelInfo, prefs: ModelPrefs | undefined) => prefs?.[p]?.on?.[m.id] ?? m.defaultOn;

export function enabledModels(p: RealProvider, prefs: ModelPrefs | undefined, health: Partial<Record<RealProvider, ProviderHealth>>): ModelInfo[] {
  return catalog(p, prefs, health).filter((m) => isOn(p, m, prefs));
}

/** on: switched on. off: in the list but switched off. unknown: not in the list (or the list is empty). */
export function modelState(p: RealProvider, id: string, prefs: ModelPrefs | undefined, health: Partial<Record<RealProvider, ProviderHealth>>): 'on' | 'off' | 'unknown' {
  const m = catalog(p, prefs, health).find((x) => x.id === id);
  return !m ? 'unknown' : isOn(p, m, prefs) ? 'on' : 'off';
}

/** What a Settings save may set: known providers, string ids, true/false, a capped added list. */
export function cleanModelPrefs(input: any, was: ModelPrefs): ModelPrefs {
  const out = emptyModelPrefs();
  for (const p of ALL_PROVIDERS) {
    const x = input?.[p];
    if (!x || typeof x !== 'object') {
      out[p] = was[p] ?? out[p];
      continue;
    }
    const ok = (id: unknown): id is string => validModelId(typeof id === 'string' ? id.trim() : id);
    for (const [id, v] of Object.entries(x.on ?? {})) if (ok(id) && typeof v === 'boolean') out[p].on[id] = v;
    out[p].added = [...new Set((Array.isArray(x.added) ? x.added : []).filter(ok).map((id: string) => id.trim()))].slice(0, 40) as string[];
  }
  return out;
}

/** A default model that is switched off goes back to the CLI default (Auto, for local). */
export function resetOffDefaults(s: Settings, health: Partial<Record<RealProvider, ProviderHealth>>) {
  const off = (p: RealProvider, id: string) => !!id && modelState(p, id, s.models, health) === 'off';
  if ((s.pmProvider === 'claude' || s.pmProvider === 'codex') && off(s.pmProvider, s.pmModel)) s.pmModel = '';
  if (off('claude', s.claudeWorkerModel)) s.claudeWorkerModel = '';
  if (off('codex', s.codexWorkerModel)) s.codexWorkerModel = '';
  if (off('local', s.localModel)) s.localModel = '';
  for (const id of HOSTED_IDS) if (off(id, s[HOSTED_MODEL_SETTING[id]])) s[HOSTED_MODEL_SETTING[id]] = '';
  for (const id of ACP_IDS) if (off(id, s[ACP_MODEL_SETTING[id]])) s[ACP_MODEL_SETTING[id]] = '';
}
