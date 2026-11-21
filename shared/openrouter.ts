// OpenRouter: one key and pay-as-you-go credit for hundreds of models from many companies. Chief
// runs them through Claude Code, pointed at OpenRouter's Anthropic-compatible address, like coding
// plans. Unlike a plan, every request costs credit, so Chief prices each turn itself (Claude Code
// would price it as Anthropic) and never moves work there on its own.

export const OPENROUTER = {
  baseUrl: 'https://openrouter.ai/api',
  modelsUrl: 'https://openrouter.ai/api/v1/models?supported_parameters=tools',
  keyUrl: 'https://openrouter.ai/api/v1/key',
  keysPage: 'https://openrouter.ai/settings/keys',
  creditsPage: 'https://openrouter.ai/settings/credits',
  privacyPage: 'https://openrouter.ai/settings/privacy',
};

/** USD per token. */
export interface Price {
  in: number;
  out: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface OpenRouterModel {
  id: string;
  label: string;
  note?: string;
  price?: Price;
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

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

/** OpenRouter's model list, as Chief offers it: models that can use tools (Chief's agents need
 *  them), without batch variants (those answer hours later). Cheapest first within each company is
 *  OpenRouter's job; Chief keeps its order. */
export function parseOpenRouterModels(json: unknown): OpenRouterModel[] {
  const data = (json as any)?.data;
  if (!Array.isArray(data)) return [];
  const out: OpenRouterModel[] = [];
  for (const m of data) {
    const id = typeof m?.id === 'string' ? m.id : '';
    if (!id || id.endsWith(':batch') || !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/.test(id)) continue;
    const params: unknown[] = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
    if (!params.includes('tools')) continue;
    const p = m.pricing ?? {};
    const pin = num(p.prompt);
    const pout = num(p.completion);
    const price: Price | undefined = pin === undefined || pout === undefined ? undefined : { in: pin, out: pout, cacheRead: num(p.input_cache_read), cacheWrite: num(p.input_cache_write) };
    const ctx = num(m.context_length);
    const note = [priceNote(price), ctx ? `${ctx >= 1e6 ? `${+(ctx / 1e6).toFixed(1)}M` : `${Math.round(ctx / 1000)}k`} context` : ''].filter(Boolean).join(' · ');
    out.push({ id, label: typeof m.name === 'string' && m.name.trim() ? m.name.trim().slice(0, 80) : id, note: note || undefined, price });
  }
  return out;
}

export interface Usage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/** What a turn cost at OpenRouter's prices. Cached input is priced as cached when the model says
 *  how, else as normal input. */
export function costOf(p: Price | undefined, u: Usage): number {
  if (!p) return 0;
  const cr = u.cacheRead ?? 0;
  const cw = u.cacheWrite ?? 0;
  return u.input * p.in + u.output * p.out + cr * (p.cacheRead ?? p.in) + cw * (p.cacheWrite ?? p.in);
}
