// The coding plan the user set up (shared/plans.ts): which one, and its key. The key lives in the
// Keychain; ~/.chief/plan.json holds only the plan's id and the key's name. It's never sent to the
// app, and agents never get it in their environment: Claude Code fetches it itself (apiKeyHelper).
import fs from 'node:fs';
import path from 'node:path';
import { HOME, state } from './store.ts';
import { forget, hide, isMissing, isPlain, printCommand, reveal } from './secrets.ts';
import { planById, type CodingPlan } from '../shared/plans.ts';

const FILE = path.join(HOME, 'plan.json');
const SECRET = 'plan.key';

function read(): { plan?: CodingPlan; key: string } {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const plan = planById(raw.id);
    const stored = String(raw.key ?? '');
    const key = reveal(SECRET, stored) ?? '';
    // A key left in the file from a test copy or an older Chief: move it into the Keychain.
    if (plan && isPlain(stored)) write(plan.id, key);
    return { plan, key: isMissing(key) ? '' : key };
  } catch {
    return { key: '' };
  }
}

function write(id: string, key: string) {
  fs.writeFileSync(FILE, JSON.stringify({ id, key: hide(SECRET, key) }), { mode: 0o600 });
  fs.chmodSync(FILE, 0o600);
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
export function cleanKey(raw: unknown): string {
  const k = String(raw ?? '').trim();
  if (!k) throw new Error('Paste the key from your plan’s page.');
  if (k.length < 16 || k.length > 400 || /\s/.test(k)) throw new Error('That doesn’t look like a key. Copy it again from your plan’s page.');
  return k;
}

export function savePlan(id: string, key: string) {
  const plan = planById(id);
  if (!plan) throw new Error('Unknown coding plan.');
  write(plan.id, cleanKey(key));
  publishPlan();
}

export function removePlan() {
  read(); // so the Keychain item is known this run and can be deleted
  forget(SECRET);
  fs.rmSync(FILE, { force: true });
  publishPlan();
}

/** For a turn on the plan: its address, and the command Claude Code runs to get the key. */
export function planRun(): { baseUrl: string; keyCommand: string } {
  const plan = currentPlan();
  if (!plan) throw new Error('No coding plan is set up. Add one in Settings › Models.');
  return { baseUrl: plan.baseUrl, keyCommand: printCommand(SECRET, FILE) };
}
