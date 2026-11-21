// The coding plan the user set up (shared/plans.ts): which one, and its key. The key lives in the
// Keychain; ~/.chief/plan.json holds only the plan's id and the key's name. It's never sent to the
// app, and agents never get it in their environment: Claude Code fetches it itself (apiKeyHelper).
import path from 'node:path';
import { HOME, state } from './store.ts';
import { keyFile } from './secrets.ts';
import { planById, type CodingPlan } from '../shared/plans.ts';

const store = keyFile(path.join(HOME, 'plan.json'), 'plan.key');

function read(): { plan?: CodingPlan; key: string } {
  const { key, fields } = store.read();
  return { plan: planById(fields.id), key };
}

/** What the app sees: the plan and the last characters of its key. */
export function publishPlan() {
  const { plan, key } = read();
  state.plan = plan && key ? { id: plan.id, key: `ending …${key.slice(-4)}` } : null;
}

/** The plan in use, if it has a key. */
export function currentPlan(): CodingPlan | undefined {
  const { plan, key } = read();
  return plan && key ? plan : undefined;
}

/** A key as pasted: no spaces inside, a sensible length. Throws with a plain reason otherwise. */
export function cleanKey(raw: unknown, where = 'your plan’s page'): string {
  const k = String(raw ?? '').trim();
  if (!k) throw new Error(`Paste the key from ${where}.`);
  if (k.length < 16 || k.length > 400 || /\s/.test(k)) throw new Error(`That doesn’t look like a key. Copy it again from ${where}.`);
  return k;
}

export function savePlan(id: string, key: string) {
  const plan = planById(id);
  if (!plan) throw new Error('Unknown coding plan.');
  store.write({ id: plan.id }, cleanKey(key));
  publishPlan();
}

export function removePlan() {
  store.remove();
  publishPlan();
}

/** For a turn on the plan: its address, and the command Claude Code runs to get the key. */
export function planRun(): { baseUrl: string; keyCommand: string } {
  const plan = currentPlan();
  if (!plan) throw new Error('No coding plan is set up. Add one in Settings › Models.');
  return { baseUrl: plan.baseUrl, keyCommand: store.command() };
}
