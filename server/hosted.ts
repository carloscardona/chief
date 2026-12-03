// Hosted providers (shared/hosted.ts): for each one, the key, the key's credit, and the list of
// models. A key is kept in the Keychain, never sent to the app, and fetched by Claude Code itself
// (apiKeyHelper). Chief keeps a copy of each model list in ~/.chief and loads it again once a day.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, changed, state } from './store.ts';
import { keyFile } from './secrets.ts';
import { HOSTED, HOSTED_IDS, type HostedCredit, type HostedId, type HostedModel, type Price } from '../shared/hosted.ts';

const DAY = 24 * 3600_000;
const CREDIT_EVERY = 5 * 60_000;
const UA = { 'User-Agent': 'Chief' };

/** A key as pasted: no spaces inside, a sensible length. Throws with a plain reason otherwise. */
export function cleanKey(raw: unknown, where: string): string {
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

type Credit = HostedCredit;

/** One hosted provider's key, credit and models. The files are named after it
 *  (openrouter.json, openrouter-models.json), as they were before there was more than one. */
function account(id: HostedId) {
  const info = HOSTED[id];
  const store = keyFile(path.join(HOME, `${id}.json`), `${id}.key`);
  const modelsFile = path.join(HOME, `${id}-models.json`);
  let models: HostedModel[] = [];
  let modelsAt = 0;
  let credit: Credit = {};
  let creditBusy = false;
  try {
    const saved = JSON.parse(fs.readFileSync(modelsFile, 'utf8'));
    models = Array.isArray(saved.models) ? saved.models : [];
    modelsAt = Number(saved.at) || 0;
  } catch {
    /* none yet */
  }

  const has = () => !!store.read().key;

  /** The key's credit from the provider. Throws with a plain reason if the key isn't accepted. */
  async function checkKey(key: string): Promise<Credit> {
    let r: Response;
    try {
      r = await fetch(info.keyUrl, { headers: { ...UA, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
    } catch (e: any) {
      throw new Error(`Couldn’t reach ${info.name}: ${e?.message ?? e}`);
    }
    if (r.status === 401 || r.status === 403) throw new Error(`${info.name} didn’t accept that key. Copy it again from ${info.keyWhere}.`);
    if (!r.ok) throw new Error(`${info.name} answered HTTP ${r.status}. Try again in a minute.`);
    return { ...info.parseCredit(await r.json()), checkedAt: Date.now() };
  }

  function publish() {
    const { key } = store.read();
    state[id] = key ? { key: `ending …${key.slice(-4)}`, ...credit } : null;
  }

  return {
    id,
    info,
    has,
    checkKey,
    publish,
    models: () => models,
    priceOf: (model: string | undefined): Price | undefined => (model ? models.find((m) => m.id === model)?.price : undefined),

    /** Load the model list again if it's a day old (or `force`). Keeps the old list if the provider can't be reached. */
    async refreshModels(force = false): Promise<number> {
      if (!force && models.length && Date.now() - modelsAt < DAY) return models.length;
      const { key } = store.read();
      if (info.modelsNeedKey && !key) return models.length;
      try {
        const headers = info.modelsNeedKey ? { ...UA, Authorization: `Bearer ${key}` } : UA;
        const r = await fetch(info.modelsUrl, { headers, signal: AbortSignal.timeout(20_000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const got = info.parseModels(await r.json());
        if (got.length) {
          models = got;
          modelsAt = Date.now();
          fs.writeFileSync(modelsFile, JSON.stringify({ at: modelsAt, models }));
        }
      } catch (e: any) {
        console.error(`[chief] couldn't load ${info.name}'s model list: ${e?.message ?? e}`);
      }
      return models.length;
    },

    /** Check the key with the provider, then keep it. `check` is for tests. */
    async saveKey(raw: unknown, check = checkKey) {
      const key = cleanKey(raw, info.keyWhere);
      credit = await check(key);
      store.write({}, key);
      // A list that came with another key may name models this one can't use.
      if (info.modelsNeedKey) modelsAt = 0;
      publish();
    },

    remove() {
      store.remove();
      credit = {};
      if (info.modelsNeedKey) {
        models = [];
        modelsAt = 0;
        fs.rmSync(modelsFile, { force: true });
      }
      publish();
    },

    /** Ask the provider for the key's credit again (at most every 5 minutes, unless `force`). */
    async refreshCredit(force = false) {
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
      publish();
      changed();
    },

    /** For a turn: the provider's address, and the command Claude Code runs to get the key. */
    run(): { baseUrl: string; keyCommand: string } {
      if (!has()) throw new Error(`${info.name} isn’t set up. Add its key in Settings › AI accounts.`);
      return { baseUrl: info.baseUrl, keyCommand: store.command() };
    },
  };
}

export type HostedAccount = ReturnType<typeof account>;
export const hosted: Record<HostedId, HostedAccount> = Object.fromEntries(HOSTED_IDS.map((id) => [id, account(id)])) as Record<HostedId, HostedAccount>;

export function publishHosted() {
  for (const id of HOSTED_IDS) hosted[id].publish();
}

/** Why a turn can't run on this hosted provider with this model, or ''. Chief prices every hosted
 *  turn itself, from the provider's list: a model without a price there (one typed in by hand, or
 *  gone from the list) would count as $0, and no cost limit or goal budget would ever stop it. */
export function hostedProblem(id: HostedId, model: string): string {
  const a = hosted[id];
  const name = a.info.name;
  if (!a.has()) return `${name} isn’t set up (Settings › AI accounts), so this can’t run there. Add its key, or run it on another provider.`;
  if (!model) return `No ${name} model is switched on (Settings › Models), so this can’t run there. Switch one on, or run it on another provider.`;
  if (!a.priceOf(model))
    return `${name} has no price for ${model} (it isn’t in ${name}’s model list), so Chief couldn’t keep it within your cost limits. Use a model from the list in Settings › Models, or run it on another provider.`;
  return '';
}
