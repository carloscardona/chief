// Getting LM Studio ready before a local agent runs: start its server if it's off, and load the
// model with a context window big enough for Chief's instructions and tools. Only for LM Studio
// on this Mac (its `lms` command); any other local server is used as it is.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MIN_CONTEXT = 32_768;
const LMS = path.join(os.homedir(), '.lmstudio', 'bin', 'lms');

export const hasLms = () => fs.existsSync(LMS);

function lms(args: string[], timeout = 180_000): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(LMS, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (e, out, err) =>
      e
        ? reject(
            new Error(
              String(err || out || e.message)
                .trim()
                .split('\n')
                .slice(-3)
                .join(' '),
            ),
          )
        : resolve(String(out)),
    ),
  );
}

/** LM Studio on this machine, so `lms` controls it. */
export function isLocalLmStudio(base: string) {
  try {
    const u = new URL(base);
    return hasLms() && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

const root = (base: string) => base.replace(/\/+$/, '').replace(/\/v1$/, '');

export interface LmModel {
  id: string;
  loaded: boolean;
  context: number;
  max: number;
}

/** Chat models the server offers, or null when the server isn't answering. */
export async function serverModels(base: string): Promise<LmModel[] | null> {
  try {
    const r = await fetch(`${root(base)}/api/v0/models`, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    const j: any = await r.json();
    return (j.data ?? [])
      .filter((m: any) => m.type === 'llm' || m.type === 'vlm')
      .map((m: any) => ({ id: m.id, loaded: m.state === 'loaded', context: m.loaded_context_length ?? 0, max: m.max_context_length ?? MIN_CONTEXT }));
  } catch {
    return null;
  }
}

/** Downloaded chat models, read from disk; works while the server is off. */
export async function downloadedModels(): Promise<string[]> {
  if (!hasLms()) return [];
  try {
    const list = JSON.parse(await lms(['ls', '--json'], 15_000));
    return list.filter((m: any) => m.type === 'llm' || m.type === 'vlm').map((m: any) => m.modelKey);
  } catch {
    return [];
  }
}

let pending: Promise<string> | null = null;

/** Make sure `model` (or the best available one) is loaded and served. Returns the model id.
 *  Concurrent callers share one attempt. */
export function ensureLocal(base: string, model: string, onStep: (s: string) => void = () => {}): Promise<string> {
  if (!isLocalLmStudio(base)) return Promise.resolve(model);
  pending ??= prepare(base, model, onStep).finally(() => (pending = null));
  return pending;
}

async function prepare(base: string, wanted: string, onStep: (s: string) => void): Promise<string> {
  let models = await serverModels(base);
  if (!models) {
    onStep('Starting LM Studio’s server…');
    const port = new URL(base).port || '1234';
    await lms(['server', 'start', '--port', port], 60_000);
    for (let i = 0; i < 30 && !(models = await serverModels(base)); i++) await new Promise((r) => setTimeout(r, 500));
    if (!models) throw new Error(`Started LM Studio's server, but nothing answers at ${root(base)}.`);
  }
  const m = (wanted && models.find((x) => x.id === wanted)) || models.find((x) => x.loaded) || models[0];
  if (!m) throw new Error('LM Studio has no chat models downloaded.');
  if (wanted && m.id !== wanted) throw new Error(`LM Studio doesn't have the model "${wanted}". Pick another in Chief's Settings.`);
  const need = Math.min(MIN_CONTEXT, m.max);
  if (m.loaded && m.context >= need) return m.id;

  onStep(`Loading ${m.id} in LM Studio…`);
  // A model loaded with a small window has to be reloaded to change it.
  if (m.loaded) await lms(['unload', m.id], 60_000);
  await lms(['load', m.id, '--context-length', String(need), '-y']);
  const after = (await serverModels(base))?.find((x) => x.id === m.id);
  if (!after?.loaded) throw new Error(`LM Studio didn't finish loading ${m.id}.`);
  return m.id;
}

/** Free the memory LM Studio is using for Chief: unload every model and stop its server.
 *  (LM Studio itself stays open.) The next local job starts and loads it again. */
export async function stopLocal(base: string): Promise<void> {
  if (!isLocalLmStudio(base)) throw new Error('Chief can only stop LM Studio on this Mac.');
  pending = null;
  await lms(['unload', '--all'], 60_000).catch((e) => {
    // Nothing loaded is fine.
    if (!/no models|not loaded|nothing/i.test(String(e?.message))) throw e;
  });
  await lms(['server', 'stop'], 30_000).catch(() => {});
}
