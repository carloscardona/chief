// OpenRouter (shared/openrouter.ts): the key, the key's credit, and the list of models. The key is
// kept in the Keychain, never sent to the app, and fetched by Claude Code itself (apiKeyHelper).
// The model list is public; Chief keeps a copy in ~/.chief and loads it again once a day.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, changed, state } from './store.ts';
import { keyFile } from './secrets.ts';
import { OPENROUTER, parseOpenRouterModels, type OpenRouterModel, type Price } from '../shared/openrouter.ts';

const store = keyFile(path.join(HOME, 'openrouter.json'), 'openrouter.key');
const MODELS_FILE = path.join(HOME, 'openrouter-models.json');
const DAY = 24 * 3600_000;
const CREDIT_EVERY = 5 * 60_000;
const UA = { 'User-Agent': 'Chief' };

/** A key as pasted: no spaces inside, a sensible length. Throws with a plain reason otherwise. */
export function cleanKey(raw: unknown, where = 'openrouter.ai › Keys'): string {
  const k = String(raw ?? '').trim();
  if (!k) throw new Error(`Paste the key from ${where}.`);
  if (k.length < 16 || k.length > 400 || /\s/.test(k)) throw new Error(`That doesn’t look like a key. Copy it again from ${where}.`);
  return k;
}

/** Coding plans were removed in 0.1.3: forget a plan's key left from 0.1.2 (file and Keychain item). */
export function forgetOldPlanKey() {
  const file = path.join(HOME, 'plan.json');
  if (fs.existsSync(file)) keyFile(file, 'plan.key').remove();
}

let models: OpenRouterModel[] = [];
let modelsAt = 0;
try {
  const saved = JSON.parse(fs.readFileSync(MODELS_FILE, 'utf8'));
  models = Array.isArray(saved.models) ? saved.models : [];
  modelsAt = Number(saved.at) || 0;
} catch {
  /* none yet */
}

export const openrouterModels = () => models;
export const priceOf = (id: string | undefined): Price | undefined => (id ? models.find((m) => m.id === id)?.price : undefined);

/** Load the model list again if it's a day old (or `force`). Keeps the old list if OpenRouter can't be reached. */
export async function refreshOpenRouterModels(force = false): Promise<number> {
  if (!force && models.length && Date.now() - modelsAt < DAY) return models.length;
  try {
    const r = await fetch(OPENROUTER.modelsUrl, { headers: UA, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const got = parseOpenRouterModels(await r.json());
    if (got.length) {
      models = got;
      modelsAt = Date.now();
      fs.writeFileSync(MODELS_FILE, JSON.stringify({ at: modelsAt, models }));
    }
  } catch (e: any) {
    console.error(`[chief] couldn't load OpenRouter's model list: ${e?.message ?? e}`);
  }
  return models.length;
}

type Credit = NonNullable<typeof state.openrouter>;
let credit: Omit<Credit, 'key'> = {};

/** The key's credit from OpenRouter. Throws with a plain reason if the key isn't accepted. */
export async function checkKey(key: string): Promise<Omit<Credit, 'key'>> {
  let r: Response;
  try {
    r = await fetch(OPENROUTER.keyUrl, { headers: { ...UA, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
  } catch (e: any) {
    throw new Error(`Couldn’t reach OpenRouter: ${e?.message ?? e}`);
  }
  if (r.status === 401 || r.status === 403) throw new Error('OpenRouter didn’t accept that key. Copy it again from openrouter.ai › Keys.');
  if (!r.ok) throw new Error(`OpenRouter answered HTTP ${r.status}. Try again in a minute.`);
  const d = ((await r.json()) as any)?.data ?? {};
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return { usage: n(d.usage) ?? 0, limit: n(d.limit), remaining: n(d.limit_remaining), free: !!d.is_free_tier, checkedAt: Date.now() };
}

export function publishOpenRouter() {
  const { key } = store.read();
  state.openrouter = key ? { key: `ending …${key.slice(-4)}`, ...credit } : null;
}

export const hasOpenRouter = () => !!store.read().key;

/** Check the key with OpenRouter, then keep it. `check` is for tests. */
export async function saveOpenRouterKey(raw: unknown, check = checkKey) {
  const key = cleanKey(raw, 'openrouter.ai › Keys');
  credit = await check(key);
  store.write({}, key);
  publishOpenRouter();
}

export function removeOpenRouter() {
  store.remove();
  credit = {};
  publishOpenRouter();
}

let creditBusy = false;
/** Ask OpenRouter for the key's credit again (at most every 5 minutes, unless `force`). */
export async function refreshCredit(force = false) {
  const { key } = store.read();
  if (!key || creditBusy || (!force && credit.checkedAt && Date.now() - credit.checkedAt < CREDIT_EVERY)) return;
  creditBusy = true;
  try {
    credit = await checkKey(key);
  } catch (e: any) {
    credit = { ...credit, checkedAt: Date.now(), error: e.message };
  } finally {
    creditBusy = false;
  }
  publishOpenRouter();
  changed();
}

/** For a turn on OpenRouter: its address, and the command Claude Code runs to get the key. */
export function openrouterRun(): { baseUrl: string; keyCommand: string } {
  if (!hasOpenRouter()) throw new Error('OpenRouter isn’t set up. Add its key in Settings › AI accounts.');
  return { baseUrl: OPENROUTER.baseUrl, keyCommand: store.command() };
}
