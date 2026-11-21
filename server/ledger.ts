// What was already done outside Chief: each step the user approved and each n8n run Chief made on its
// own. After a retry, a switch to another provider or a restart, an agent may try the same thing
// again; the ledger lets Chief say "looks like a repeat" and tell the agent what's already done,
// so an email isn't sent twice.
import { createHash } from 'node:crypto';
import type { Agent, LedgerEntry } from '../shared/types.ts';
import { changed, state } from './store.ts';

const KEEP = 500;
const KEEP_MS = 30 * 86_400_000;
/** How far back a repeat counts. */
export const REPEAT_MS = 7 * 86_400_000;

/** The same input, in any key order or spacing, gives the same text. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.keys(v as object)
        .sort()
        .map((k) => [k, canonical((v as any)[k])]),
    );
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : v;
}

/** One action's fingerprint: the tool and its input. */
export function actionKey(tool: string, input: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify([tool, canonical(input ?? {})]))
    .digest('hex')
    .slice(0, 32);
}

/** Remember that an action was done. */
export function record(e: Omit<LedgerEntry, 'at'> & { at?: number }) {
  const now = Date.now();
  state.ledger = [...state.ledger.filter((x) => now - x.at < KEEP_MS), { ...e, at: e.at ?? now }].slice(-KEEP);
  changed();
}

/** The same action done before, in the same project (or by the same agent, for errands), recently. */
export function findRepeat(key: string, scope: { projectId?: string; agentId: string }, within = REPEAT_MS, now = Date.now()): LedgerEntry | undefined {
  return [...state.ledger].reverse().find((e) => e.key === key && now - e.at < within && (scope.projectId ? e.projectId === scope.projectId : e.agentId === scope.agentId));
}

const when = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** "Looks like a repeat" text for an approval, or '' if it isn't one. */
export function repeatNote(e: LedgerEntry | undefined): string {
  if (!e) return '';
  const who = state.agents.find((a) => a.id === e.agentId)?.name ?? (e.agentId === 'pm' ? 'Chief' : e.agentId);
  return `the same action was already done ${when(e.at)} (${e.via === 'approved' ? 'you approved it' : 'run automatically'}, by ${who})`;
}

/** What this agent, or anything on its task, already did: told to an agent that resumes or moved provider. */
export function doneFor(agent: Agent): string {
  const mine = state.ledger.filter((e) => e.agentId === agent.id || (agent.taskId && e.taskId === agent.taskId));
  if (!mine.length) return '';
  return `Already done for this work (don't do these again; check their results instead): ${mine
    .slice(-12)
    .map((e) => `${e.summary} (${when(e.at)})`)
    .join('; ')}.`;
}
