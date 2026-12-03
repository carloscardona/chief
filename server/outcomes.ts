// The track record: how each worker's job turned out (one entry per worker, updated as each turn
// ends), and the verdicts on it from the user or Chief. shared/scorecard.ts sums it up for Chief's
// snapshot and the Track record page.
import { JOB_KINDS, type Agent, type JobKind, type Outcome } from '../shared/types.ts';
import { applyVerdict } from '../shared/scorecard.ts';
import { isHostedId } from '../shared/hosted.ts';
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
    taskId: agent.taskId,
    goalId: agent.goalId,
    kind: asKind(agent.kind),
    provider: agent.provider,
    model,
    status,
    turns: o.turns + 1,
    steps: agent.toolCalls,
    minutes: Math.round((o.minutes + Math.max(0, minutes)) * 10) / 10,
    usd: isHostedId(agent.provider) ? Math.round(agent.costUsd * 1e6) / 1e6 : 0,
    tokensIn: agent.tokensIn || 0,
    tokensOut: agent.tokensOut || 0,
    fellBack: agent.fellBackFrom ? true : undefined,
    updatedAt: now,
  });
}

/** A follow-up to a worker whose job had finished: its work wasn't usable as delivered. */
export function noteSentBack(agentId: string) {
  const o = state.outcomes.find((x) => x.agentId === agentId);
  if (o?.status !== 'done') return;
  o.sentBack = (o.sentBack ?? 0) + 1;
  changed();
}

/** A new job on a task: earlier finished jobs of the same kind on it were redone. Jobs that only
 *  share a name don't count, and neither do the other kinds of job a task holds (research, then coding). */
export function noteRedo(agent: Agent) {
  if (!agent.taskId || agent.quick) return;
  const kind = asKind(agent.kind);
  for (const o of state.outcomes) if (o.taskId === agent.taskId && o.agentId !== agent.id && o.kind === kind && !o.redoneBy) o.redoneBy = agent.id;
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
