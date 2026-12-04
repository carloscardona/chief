// What Chief itself (not its workers) was sent and who answered, per conversation.
//
// - Each reply's "result" event carries `reply`: the provider and model that answered, how many
//   tool steps the turn took, and what it cost on a pay-per-use provider. The chat shows it as a
//   quiet line under the reply.
// - The last turn's instructions (the system prompt and the message with Chief's snapshot) are
//   kept in memory per conversation, for "What Chief was told". They are never written to disk,
//   and anything that looks like a key or token is hidden before they leave the server.
import type express from 'express';
import type { Agent, AgentEvent, Provider } from '../shared/types.ts';
import { redactUrls } from './providers.ts';
import { state } from './store.ts';
import { uiKey } from './uiKey.ts';

export interface Told {
  at: number;
  provider: Provider;
  model?: string;
  system: string;
  prompt: string;
}

/** The last turn's instructions, by conversation ("main" or a project id). */
const told = new Map<string, Told>();
/** Where Chief's running turn started counting from. */
let start = { tools: 0, cost: 0 };

/** Chief's turn is starting with this system prompt and message: keep them, and start counting.
 *  Returns the system prompt, so it can be used inline where the turn is launched. */
export function notePmTurn(agent: Agent, system: string, prompt: string): string {
  start = { tools: agent.toolCalls, cost: agent.costUsd };
  told.set(state.pmActiveThread || 'main', { at: Date.now(), provider: agent.provider, model: agent.activeModel || agent.model, system, prompt });
  return system;
}

/** Who answered Chief's turn, for its result event. Nothing for workers (their drawer shows it). */
export function replyInfo(agent: Agent): Pick<AgentEvent, 'reply'> {
  if (agent.role !== 'pm') return {};
  const cost = agent.costUsd - start.cost;
  const model = agent.activeModel || agent.model;
  const t = told.get(state.pmActiveThread || 'main');
  if (t && model) t.model = model;
  return { reply: { provider: agent.provider, ...(model ? { model } : {}), steps: Math.max(0, agent.toolCalls - start.tools), ...(cost > 0 ? { costUsd: Math.round(cost * 1e6) / 1e6 } : {}) } };
}

/** Keys, tokens and the app's own key, hidden. Ordinary words, ids and dates are left alone. */
export function hideSecrets(text: string): string {
  const key = uiKey();
  let out = key ? text.split(key).join('[hidden key]') : text;
  out = redactUrls(out)
    .replace(/\b(bearer|authorization)(\s*[:=]?\s*)[A-Za-z0-9._~+/-]{12,}=*/gi, '$1$2[hidden]')
    .replace(/\b(api[_-]?key|token|secret|password|passwd|passcode)(["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, '$1$2[hidden]')
    .replace(/\b(sk|pk|rk|ghp|gho|ghs|github_pat|xox[abps]|glpat|AKIA)[-_]?[A-Za-z0-9_-]{16,}/g, '[hidden key]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[hidden token]')
    .replace(/[A-Za-z0-9_+=-]{32,}/g, (t) => (/[a-z]/.test(t) && /[A-Z]/.test(t) && /\d/.test(t) ? '[hidden token]' : /^[0-9a-f]{32,}$/i.test(t) ? '[hidden token]' : t));
  return out;
}

/** What the "What Chief was told" view shows for a conversation, secrets hidden. */
export function toldView(thread: string): (Told & { thread: string }) | null {
  const t = told.get(thread || 'main');
  if (!t) return null;
  return { thread: thread || 'main', at: t.at, provider: t.provider, model: t.model, system: hideSecrets(t.system), prompt: hideSecrets(t.prompt) };
}

export function mountTold(app: express.Express) {
  app.get('/api/pm/told', (req, res) => void res.json({ told: toldView(String(req.query.thread ?? 'main')) }));
}
