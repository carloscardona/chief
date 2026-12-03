// Hosted providers: one key and pay-per-use credit for many companies' models. Chief runs them
// through Claude Code, pointed at the provider's Anthropic-compatible address. Unlike a
// subscription, every request costs credit, so Chief prices each turn itself (Claude Code would
// price it as Anthropic) and never moves work there on its own. Each provider is one entry in
// HOSTED: its addresses, and how to read its model list and its key's credit.

export type HostedId = 'openrouter' | 'stav';
export const HOSTED_IDS: HostedId[] = ['openrouter', 'stav'];
export const isHostedId = (p: unknown): p is HostedId => p === 'openrouter' || p === 'stav';

/** USD per token. */
export interface Price {
  in: number;
  out: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface HostedModel {
  id: string;
  label: string;
  note?: string;
  price?: Price;
}

/** A key's credit, as its provider reports it (USD). */
export interface HostedCredit {
  usage?: number;
  limit?: number | null;
  remaining?: number | null;
  free?: boolean;
  checkedAt?: number;
  error?: string;
  /** The currency the provider charges in, when it isn't US dollars: the amounts above are then
   *  converted, so approximate. */
  billedIn?: string;
}

export interface HostedInfo {
  id: HostedId;
  name: string;
  /** Claude Code's ANTHROPIC_BASE_URL. */
  baseUrl: string;
  modelsUrl: string;
  /** The model list depends on the key (Stav lists what the key's workspace may use). */
  modelsNeedKey: boolean;
  keyUrl: string;
  keysPage: string;
  /** Where the key comes from, as a person would find it. */
  keyWhere: string;
  keyPlaceholder: string;
  creditsPage: string;
  /** Where the account says which of its providers may see prompts. */
  privacyPage: string;
  parseModels: (json: unknown) => HostedModel[];
  /** The key's credit from the provider's answer. Throws with a plain reason when Chief can't use the key. */
  parseCredit: (json: unknown) => Omit<HostedCredit, 'checkedAt' | 'error'>;
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};
const amount = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/;

/** "$0.30 / $1.20" per million tokens, in and out. */
export function priceNote(p: Price | undefined): string {
  if (!p) return '';
  if (p.in === 0 && p.out === 0) return 'Free';
  const m = (x: number) => {
    const v = x * 1e6;
    return `$${v >= 10 ? v.toFixed(0) : v.toFixed(2).replace(/\.00$/, '')}`;
  };
  return `${m(p.in)} in / ${m(p.out)} out per million tokens`;
}

const contextNote = (ctx: number | undefined) => (ctx ? `${ctx >= 1e6 ? `${+(ctx / 1e6).toFixed(1)}M` : `${Math.round(ctx / 1000)}k`} context` : '');

/** A price from OpenRouter-style `pricing`: per token, as strings. */
function priceFrom(p: any): Price | undefined {
  const pin = num(p?.prompt);
  const pout = num(p?.completion);
  return pin === undefined || pout === undefined ? undefined : { in: pin, out: pout, cacheRead: num(p.input_cache_read), cacheWrite: num(p.input_cache_write) };
}

function toModel(m: any, price: Price | undefined, ctx: number | undefined): HostedModel {
  const note = [priceNote(price), contextNote(ctx)].filter(Boolean).join(' · ');
  return { id: m.id, label: typeof m.name === 'string' && m.name.trim() ? m.name.trim().slice(0, 80) : m.id, note: note || undefined, price };
}

/** OpenRouter's model list, as Chief offers it: models that can use tools (Chief's agents need
 *  them), without batch variants (those answer hours later). Cheapest first within each company is
 *  OpenRouter's job; Chief keeps its order. */
export function parseOpenRouterModels(json: unknown): HostedModel[] {
  const data = (json as any)?.data;
  if (!Array.isArray(data)) return [];
  const out: HostedModel[] = [];
  for (const m of data) {
    const id = typeof m?.id === 'string' ? m.id : '';
    if (!id || id.endsWith(':batch') || !ID.test(id)) continue;
    const params: unknown[] = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
    if (!params.includes('tools')) continue;
    out.push(toModel(m, priceFrom(m.pricing ?? {}), num(m.context_length)));
  }
  return out;
}

/** Stav's model list for the key's workspace: models that can use tools and answer on the
 *  Anthropic Messages API (the one Claude Code speaks), with a price in US dollars. A model without
 *  one (a Router, or a workspace in another currency) is left out: Chief couldn't price its turns. */
export function parseStavModels(json: unknown): HostedModel[] {
  const data = (json as any)?.data;
  if (!Array.isArray(data)) return [];
  const out: HostedModel[] = [];
  for (const m of data) {
    const id = typeof m?.id === 'string' ? m.id : '';
    if (!id || !ID.test(id)) continue;
    if (m.stav_capabilities?.tool_use !== true) continue;
    if (!Array.isArray(m.stav_surfaces) || !m.stav_surfaces.includes('messages')) continue;
    if (m.pricing?.currency !== 'USD') continue;
    const price = priceFrom(m.pricing);
    if (price) out.push(toModel(m, price, num(m.context_length)));
  }
  return out;
}

export const HOSTED: Record<HostedId, HostedInfo> = {
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api',
    modelsUrl: 'https://openrouter.ai/api/v1/models?supported_parameters=tools',
    modelsNeedKey: false,
    keyUrl: 'https://openrouter.ai/api/v1/key',
    keysPage: 'https://openrouter.ai/settings/keys',
    keyWhere: 'openrouter.ai › Keys',
    keyPlaceholder: 'OpenRouter key (sk-or-…)',
    creditsPage: 'https://openrouter.ai/settings/credits',
    privacyPage: 'https://openrouter.ai/settings/privacy',
    parseModels: parseOpenRouterModels,
    parseCredit: (json) => {
      const d = (json as any)?.data ?? {};
      return { usage: amount(d.usage) ?? 0, limit: amount(d.limit), remaining: amount(d.limit_remaining), free: !!d.is_free_tier };
    },
  },
  stav: {
    id: 'stav',
    name: 'Stav',
    baseUrl: 'https://api.stav.ai',
    // Prices and credit in US dollars, whatever currency the workspace pays in.
    modelsUrl: 'https://api.stav.ai/v1/models?currency=USD',
    modelsNeedKey: true,
    keyUrl: 'https://api.stav.ai/v1/key?currency=USD',
    keysPage: 'https://stav.ai/app/connect/api-keys',
    keyWhere: 'stav.ai › API keys',
    keyPlaceholder: 'Stav key (sk_stav_live_…)',
    creditsPage: 'https://stav.ai/app/billing',
    privacyPage: 'https://stav.ai/app/govern/policies',
    parseModels: parseStavModels,
    parseCredit: (json) => {
      const d = (json as any)?.data ?? {};
      const currency = typeof d.stav_currency === 'string' ? d.stav_currency : 'USD';
      // Chief counts money in US dollars. Stav converts when asked; if it answers in another
      // currency anyway, the amounts would be read wrong.
      if (currency !== 'USD') throw new Error(`Chief counts in US dollars, and Stav answered in ${currency}. Try again later, or use a key from a workspace whose currency is USD.`);
      const billed = typeof d.stav_billing?.currency === 'string' && d.stav_billing.currency !== 'USD' ? d.stav_billing.currency : undefined;
      return { usage: amount(d.usage) ?? 0, limit: amount(d.limit), remaining: amount(d.limit_remaining), free: false, billedIn: billed };
    },
  },
};

export interface Usage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/** What a turn cost at the provider's prices. Cached input is priced as cached when the model says
 *  how, else as normal input. */
export function costOf(p: Price | undefined, u: Usage): number {
  if (!p) return 0;
  const cr = u.cacheRead ?? 0;
  const cw = u.cacheWrite ?? 0;
  return u.input * p.in + u.output * p.out + cr * (p.cacheRead ?? p.in) + cw * (p.cacheWrite ?? p.in);
}
