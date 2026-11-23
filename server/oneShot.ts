// One question to the cheapest model that can answer: the local model first (free, stays on this
// Mac), then Claude's smallest model, then Codex, skipping any that's paused or out of usage. No
// tools, no agent loop. Used by the nightly memory review and by watches.
import { execFile } from 'node:child_process';
import os from 'node:os';
import { state } from './store.ts';
import { childEnv } from './providers.ts';
import { ensureLocal, isLocalLmStudio } from './lmstudio.ts';
import { localModel } from './agents.ts';
import { isLimited } from './limits.ts';

const TIMEOUT_MS = 180_000;
export type Cheap = 'local' | 'claude' | 'codex';

/** Swappable in tests. */
export const models: Record<Cheap, (prompt: string) => Promise<string>> = {
  async local(prompt: string): Promise<string> {
    if (state.mock) throw new Error('the demo has no real models');
    const base = state.settings.localBaseUrl;
    const h = state.health.local;
    if (state.settings.paused?.local) throw new Error('the local model is paused');
    if (!h.installed || !(h.models?.length ?? 0)) throw new Error('no local model is available');
    let model = localModel();
    if (isLocalLmStudio(base)) model = await ensureLocal(base, model);
    const root = base.replace(/\/+$/, '').replace(/\/v1$/, '').replace('//localhost', '//127.0.0.1');
    const body = { model, messages: [{ role: 'user', content: prompt }], max_tokens: 1200, temperature: 0.2, stream: false };
    const res = await fetch(`${root}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer lm-studio' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`LM Studio answered HTTP ${res.status}`);
    const j: any = await res.json();
    return String(j?.choices?.[0]?.message?.content ?? '');
  },
  claude: (prompt: string) => cli('claude', ['-p', prompt, '--model=haiku', '--max-turns', '1', '--strict-mcp-config', '--setting-sources', '', '--tools', '']),
  codex: (prompt: string) =>
    cli('codex', ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '-C', os.tmpdir(), ...(state.settings.codexWorkerModel ? [`--model=${state.settings.codexWorkerModel}`] : []), prompt]),
};

function cli(cmd: string, args: string[]): Promise<string> {
  if (state.mock) return Promise.reject(new Error('the demo has no real models'));
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { timeout: TIMEOUT_MS, env: childEnv, cwd: os.tmpdir(), maxBuffer: 4_000_000 }, (err, stdout, stderr) => {
      if (err)
        reject(
          new Error(
            String(stderr || err.message)
              .split('\n')
              .filter(Boolean)
              .slice(-1)[0] || 'it failed',
          ),
        );
      else resolve(String(stdout));
    });
    child.stdin?.end();
  });
}

/** The models to try, in order, with why any of them is skipped. */
export function plan(): { name: Cheap; skip?: string }[] {
  const ready = (p: Cheap) => {
    const h = state.health[p];
    if (state.settings.paused?.[p]) return 'paused';
    if (isLimited(p)) return 'out of usage for now';
    if (!h?.installed || !h.loggedIn) return 'not available';
    return '';
  };
  return (['local', 'claude', 'codex'] as const).map((name) => ({ name, skip: ready(name) || undefined }));
}

/** The JSON object in a model's reply (it may wrap it in prose, fences or <think>). */
export function parseJson(raw: string): any {
  const clean = raw.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/```(?:json)?/g, '');
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('no JSON in the reply');
  return JSON.parse(clean.slice(start, end + 1));
}

/** Ask for a JSON answer, trying each model in turn until one gives valid JSON. `skipped` says why
 *  the others didn't; with no answer at all, `json` is undefined. */
export async function askCheapestJson(prompt: string, allowed: (name: Cheap) => boolean = () => true): Promise<{ json?: any; by?: Cheap; skipped: string[] }> {
  const skipped: string[] = [];
  for (const step of plan()) {
    if (step.skip || !allowed(step.name)) {
      skipped.push(`${step.name}: ${step.skip ?? 'daily limit for this job reached'}`);
      continue;
    }
    try {
      return { json: parseJson(await models[step.name](prompt)), by: step.name, skipped };
    } catch (e: any) {
      skipped.push(`${step.name}: ${String(e?.message ?? e).slice(0, 160)}`);
    }
  }
  return { skipped };
}
