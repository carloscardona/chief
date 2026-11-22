// The track record: how each worker's job turned out (one entry per worker, updated as each turn
// ends), and the verdicts on it from the user or Chief. shared/scorecard.ts sums it up for Chief's
// snapshot and Settings › Models.
import { JOB_KINDS, type Agent, type JobKind, type Outcome } from '../shared/types.ts';
import { applyVerdict } from '../shared/scorecard.ts';
import { changed, getAgent, state } from './store.ts';

const KEEP = 5_000;

/** Tells Chief something on its next turn; agents.ts connects it. */
let noteChief: (text: string) => void = () => {};
export const onOutcomeNote = (fn: (text: string) => void) => (noteChief = fn);

export const asKind = (k: unknown): JobKind => (JOB_KINDS.includes(k as JobKind) ? (k as JobKind) : 'other');

/** A worker's turn ended: update its entry. `model` is what it ran on (or the provider's default). */
export function recordOutcome(agent: Agent, status: Outcome['status'], minutes: number, model: string) {
  const now = Date.now();
  let o = state.outcomes.find((x) => x.agentId === agent.id);
  if (!o) {
    o = { agentId: agent.id, agent: agent.name, kind: asKind(agent.kind), provider: agent.provider, model, status, turns: 0, steps: 0, minutes: 0, usd: 0, at: agent.createdAt || now, updatedAt: now };
    state.outcomes.push(o);
    if (state.outcomes.length > KEEP) state.outcomes.splice(0, state.outcomes.length - KEEP);
  }
  Object.assign(o, {
    agent: agent.name,
    projectId: agent.projectId,
    kind: asKind(agent.kind),
    provider: agent.provider,
    model,
    status,
    turns: o.turns + 1,
    steps: agent.toolCalls,
    minutes: Math.round((o.minutes + Math.max(0, minutes)) * 10) / 10,
    usd: agent.provider === 'openrouter' ? Math.round(agent.costUsd * 1e6) / 1e6 : 0,
    fellBack: agent.fellBackFrom ? true : undefined,
    updatedAt: now,
  });
}

/** A verdict on a worker's result, from the user (always wins) or Chief. null clears it. */
export function rateAgent(id: string, verdict: 'good' | 'bad' | null, by: 'user' | 'chief', reason?: string) {
  const agent = getAgent(id);
  if (agent?.role === 'pm') throw new Error('Only workers are rated.');
  const o = state.outcomes.find((x) => x.agentId === id);
  if (!o) throw new Error(agent ? `${agent.name} hasn't finished a turn yet, so there's nothing to rate.` : `No agent ${id}.`);
  if (!applyVerdict(o, verdict, by, reason)) return `The user already rated ${o.agent} (${o.verdict}); their verdict stands.`;
  if (by === 'user' && verdict)
    noteChief(
      `The user rated agent ${id} "${o.agent}" (${o.provider}:${o.model}, ${o.kind}) as ${verdict === 'good' ? 'GOOD' : 'BAD'}${o.reason ? `: ${o.reason}` : ''}. It's in the track record.${verdict === 'bad' ? ' If the work matters, offer to redo or fix it.' : ''}`,
    );
  changed();
  return `Rated ${o.agent} ${verdict ?? 'unrated'}.`;
}

export function resetOutcomes() {
  state.outcomes = [];
  changed();
}
