import { modelState } from '../shared/models.ts';
import { newTurn, recordProblem, turnPlaybooks } from './playbooks.ts';
import { fileReport } from './notebook.ts';
import { doneFor } from './ledger.ts';
import { emit } from './n8n.ts';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Access, Agent, BotMessage, PMQueued, Provider, RealProvider } from '../shared/types.ts';
import { describeTool } from '../shared/describe.ts';
import { HOME, WORKSPACES, addEvent, bus, changed, deleteEvents, getAgent, readEvents, state, uid, archiveEvents } from './store.ts';
import { runTurn, type Norm, type TurnHandle } from './providers.ts';
import { PM_SYSTEM, pmPrompt, workerSystem } from './prompts.ts';
import { notify } from './notify.ts';
import { changes, restore, snapshot, summary } from './checkpoints.ts';
import { ensureLocal, isLocalLmStudio } from './lmstudio.ts';
import { localHealth } from './providers.ts';
import { cancelFor, connectorsUrlFor, gateFor, n8nProxyFor, onPMNote } from './approvals.ts';
import { grantProblem, hubGrants, pmAccess } from './connectorHub.ts';
import { answerBot, onBotBusy, onBotMessage } from './bot.ts';
import { PROVIDER_NAME, clearLimit, fallbackFor, fmtTime, isLimitText, isLimited, limitFor, markLimited, resumesWhen, usedUp, waitingFor, whenReset } from './limits.ts';

const handles = new Map<string, TurnHandle>();
/** Turns that have started but are still getting ready (LM Studio loading a model) before their process runs. */
const preparing = new Set<string>();
/** Each worker turn's start, for the per-turn limits (Settings › Models). */
const turnInfo = new Map<string, { at: number; tools0: number }>();
/** Workers stopped because they reached a limit, and which one: reported, not silent. */
const limitStops = new Map<string, string>();

/** Time a worker spent waiting for the user's answers since `since`: it doesn't count against its limit. */
function approvalWaitMs(agentId: string, since: number) {
  const now = Date.now();
  return state.approvals
    .filter((a) => a.agentId === agentId && a.createdAt >= since)
    .reduce((ms, a) => ms + Math.max(0, (a.decidedAt ?? now) - a.createdAt), 0);
}

/** Stop a worker's turn if it went past a limit. */
export function checkLimits(agent: Agent, now = Date.now()) {
  if (agent.role !== 'worker' || agent.quick || agent.status !== 'running' || limitStops.has(agent.id)) return;
  const t = turnInfo.get(agent.id);
  if (!t) return;
  const L = state.settings.agentLimits;
  let reason = '';
  if (L.toolCalls > 0 && agent.toolCalls - t.tools0 >= L.toolCalls) reason = `the limit of ${L.toolCalls} tool calls per turn`;
  else if (L.minutes > 0 && now - t.at - approvalWaitMs(agent.id, t.at) > L.minutes * 60_000) reason = `the limit of ${L.minutes} minute${L.minutes === 1 ? '' : 's'} per turn`;
  if (!reason) return;
  limitStops.set(agent.id, reason);
  addEvent(agent.id, { kind: 'notice', text: `Stopped at ${reason} (Settings › Models)` });
  stopAgent(agent.id);
}
setInterval(() => {
  for (const a of state.agents) if (a.role === 'worker' && a.status === 'running') checkLimits(a);
}, 30_000).unref();
/** Follow-ups that arrived while a worker was mid-turn. */
const inbox = new Map<string, string[]>();
/** Chief's waiting line. It lives in the saved state, so a restart doesn't lose it. */
const pmInbox = state.pmInbox;
function queuePM(item: PMQueued) {
  pmInbox.push(item);
  changed();
}
/** Bot messages the current PM turn is working for: agents it starts are linked to them. */
let pmLinks: string[] = [];
/** Why the PM's current turn started: decides whether its reply is worth a notification. */
let pmTrigger: 'user' | 'update' | 'scheduled' | 'bot' = 'user';
/** Bot messages the current PM turn is answering. Such a turn runs without email and calendar. */
let pmBotIds: string[] = [];
export const inBotTurn = () => pmBotIds.length > 0;
let pmTimer: NodeJS.Timeout | null = null;

let mcpUrl = '';
let webMcpUrl = '';
let callTool: (name: string, args: any) => Promise<string> = async () => '{}';
let toolsVersion = '';
/** Wired up by the server once the tool layer exists (it depends on this module). */
export function connectTools(url: string, fn: typeof callTool, webUrl = '', version = '') {
  mcpUrl = url;
  webMcpUrl = webUrl;
  callTool = fn;
  toolsVersion = version;
}

function blankAgent(partial: Pick<Agent, 'id' | 'role' | 'name' | 'provider' | 'cwd' | 'prompt'> & Partial<Agent>): Agent {
  const now = Date.now();
  return {
    status: 'done',
    activity: '',
    result: '',
    error: '',
    todos: [],
    subagents: [],
    costUsd: 0,
    tokensIn: 0,
    tokensOut: 0,
    turns: 0,
    toolCalls: 0,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export function pm(): Agent {
  let a = getAgent('pm');
  if (!a) {
    a = blankAgent({ id: 'pm', role: 'pm', name: 'Chief', provider: state.settings.pmProvider, cwd: HOME, prompt: '' });
    state.agents.unshift(a);
    changed();
  }
  return a;
}

const runningWorkers = () => state.agents.filter((a) => a.role === 'worker' && a.status === 'running').length;
/** One local model on one machine: running several agents on it at once mostly makes each slower. */
const localBusy = () => state.agents.some((a) => a.role === 'worker' && a.provider === 'local' && a.status === 'running');
const canStart = (a: Agent) => runningWorkers() < state.settings.maxConcurrentAgents && !(a.provider === 'local' && localBusy());
/** Local agents run through the Claude Code CLI, so they share its session handling. */
const viaClaude = (a: Agent) => a.provider === 'claude' || a.provider === 'local';

export function localModel() {
  const s = state.settings;
  const h = state.health.local;
  // Automatic choice only among the models switched on in Settings › Models.
  const on = (id: string) => modelState('local', id, s.models, state.health) !== 'off';
  const models = (h.models ?? []).filter(on);
  const last = s.lastLocalModel && models.includes(s.lastLocalModel) ? s.lastLocalModel : '';
  return s.localModel || (h.loaded ?? []).filter(on)[0] || last || models[0] || '';
}

/** The model a worker with no model of its own uses: read from Settings each turn, so changing
 *  the setting also fixes agents that already exist. */
function workerDefaultModel(provider: Provider) {
  const s = state.settings;
  return provider === 'claude' ? s.claudeWorkerModel : provider === 'codex' ? s.codexWorkerModel : provider === 'local' ? localModel() : '';
}

/** Before a worker starts: if its provider is out of usage, move it to another one, or hold it
 *  until the limit resets. True if it may start now. */
function routeAround(a: Agent): boolean {
  if (!isLimited(a.provider)) return true;
  const to = fallbackFor(a);
  if (to) {
    switchProvider(a, to);
    return true;
  }
  a.status = 'queued';
  a.activity = waitingFor(a.provider);
  changed();
  return false;
}

/** Agents (and Chief) that moved provider, and the provider they left: their next prompt says so. */
const handoff = new Map<string, Provider>();

function switchProvider(a: Agent, to: RealProvider) {
  const from = a.provider;
  const label = usedUp(from);
  const now = Date.now();
  // Keep the conversation on the old provider, so going back to it (the PM does) picks it up again.
  if (a.sessionId) a.savedSessions = { ...a.savedSessions, [from]: { id: a.sessionId, live: !!a.sessionLive, at: now } };
  const back = a.savedSessions?.[to];
  const fresh = !back || now - back.at > 86_400_000;
  a.sessionId = fresh ? undefined : back.id;
  a.sessionLive = fresh ? false : back.live;
  if (a.role === 'worker') {
    a.fellBackFrom ??= { provider: from, model: a.model, at: now };
    a.model = undefined;
  }
  a.provider = to;
  handoff.set(a.id, from);
  addEvent(a.id, { kind: 'notice', text: `${label}, so ${a.role === 'pm' ? 'Chief' : 'this agent'} continues on ${PROVIDER_NAME[to]}.` });
  changed();
}

/** Most the <handoff> block may hold, and the part of it for the folder's changes. */
export const HANDOFF_MAX = 12_000;
const HANDOFF_DIFF = 8000;
const one = (s: string, n: number) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

/** What a worker taking over from another provider needs: the brief, the steps and where they
 *  stand, what changed in the folder since the work began, and the last few tool calls. */
export async function handoffBlock(a: Agent, from: Provider, withBrief: boolean): Promise<string> {
  const parts: string[] = [`This work started on ${PROVIDER_NAME[from] ?? from}, which stopped when its usage limit ran out. You're taking over in the same folder (${a.cwd}).`];
  if (withBrief) parts.push(`<brief>\n${a.prompt}\n</brief>`);
  if (a.todos?.length) {
    const mark = { completed: 'done', in_progress: 'in progress', pending: 'pending' } as const;
    parts.push(`<steps>\n${a.todos.map((t) => `- [${mark[t.status]}] ${t.text}`).join('\n')}\n</steps>`);
  }
  if (a.edits?.before && !a.edits.error) {
    try {
      const now = await snapshot(a.cwd, `Handoff ${a.name} (${a.id})`);
      const diff = await summary(a.cwd, a.edits.before, now, HANDOFF_DIFF);
      parts.push(diff ? `<changes_since_start>\n${diff}\n</changes_since_start>` : '<changes_since_start>No files changed yet.</changes_since_start>');
    } catch (e: any) {
      console.error('[chief] handoff diff failed for', a.id, e?.message ?? e);
    }
  }
  // The last 3 top-level tool calls, each with the first line of its result.
  const events = readEvents(a.id);
  const results = new Map(events.filter((e) => e.kind === 'tool_result').map((e) => [e.toolId, e]));
  const calls = events.filter((e) => e.kind === 'tool' && !e.parentToolId && !/^(TodoWrite|TaskCreate|TaskUpdate)$/.test(e.toolName ?? '')).slice(-3);
  if (calls.length) {
    const lines = calls.map((c) => {
      const d = describeTool(c.toolName ?? '', c.input);
      const r = results.get(c.toolId);
      const out = r ? `${r.isError ? 'error: ' : ''}${one(String(r.text ?? '').split('\n').find((l) => l.trim()) ?? '', 140)}` : 'no result (it was cut off)';
      return `- ${one(`${d.label} ${d.detail}`, 160)} → ${out}`;
    });
    parts.push(`<last_tool_calls>\n${lines.join('\n')}\n</last_tool_calls>`);
  }
  const done = doneFor(a);
  if (done) parts.push(done);
  parts.push('Verify each done step against the files before building on it, then carry on from where it stopped.');
  let block = `<handoff>\n${parts.join('\n\n')}\n</handoff>`;
  if (block.length > HANDOFF_MAX) block = block.slice(0, HANDOFF_MAX - 40) + '\n… (cut)\n</handoff>';
  return block;
}

/** A turn stopped because the provider's limit is used up. */
function limitHit(agent: Agent, info: { resetsAt?: number; kind?: string; text: string }) {
  const p = agent.provider;
  const fresh = !isLimited(p);
  markLimited(p, info);
  const l = limitFor(p)!;
  if (!fresh) return;
  const to = fallbackFor(agent, p);
  notify({
    title: `${PROVIDER_NAME[p]} usage limit reached`,
    body: to
      ? `Chief is moving work to ${PROVIDER_NAME[to]} until it ${l.known ? 'resets' : 'can try again'} at ${fmtTime(l.until)}.`
      : `Work on ${PROVIDER_NAME[p]} waits until ${fmtTime(l.until)}${state.settings.fallback === 'off' ? ' (fallback is off in Settings)' : ''}, then carries on.`,
    reason: 'limit',
  });
  emit('limit', { title: `${PROVIDER_NAME[p]} usage limit reached`, text: `${usedUp(p)}.${to ? ` Work moves to ${PROVIDER_NAME[to]}.` : ' Work waits for the reset.'}`, path: '/' });
}

function schedule() {
  for (const a of state.agents) {
    if (runningWorkers() >= state.settings.maxConcurrentAgents) break;
    if (a.role === 'worker' && a.status === 'queued' && routeAround(a) && canStart(a)) {
      startTurn(a, (inbox.get(a.id)?.splice(0) ?? []).join('\n\n'));
    }
  }
}

export function createWorker(opts: {
  projectId?: string;
  taskId?: string;
  name: string;
  prompt: string;
  provider?: Provider;
  model?: string;
  /** Why Chief picked this provider and model. */
  modelWhy?: string;
  access?: Access[];
  /** May build, change and fix n8n workflows. */
  n8n?: "local" | "cloud";
  /** A quick job; `prompt` already holds its inputs, `shown` is what the transcript shows instead. */
  quick?: { json: boolean; inputs: string[]; shown: string };
}): Agent {
  const project = state.projects.find((p) => p.id === opts.projectId);
  const provider = opts.quick ? 'local' : opts.provider ?? state.settings.defaultWorkerProvider;
  const cwd = project?.path ?? path.join(WORKSPACES, '_scratch');
  fs.mkdirSync(cwd, { recursive: true });
  const model = opts.model;
  const agent = blankAgent({
    id: uid('ag'),
    role: 'worker',
    name: opts.name,
    provider,
    model: model || undefined,
    playbook: turnPlaybooks().at(-1),
    modelWhy: typeof opts.modelWhy === 'string' && opts.modelWhy.trim() ? opts.modelWhy.trim().replace(/\s+/g, ' ').slice(0, 200) : undefined,
    access: opts.access?.length ? opts.access : undefined,
    n8n: opts.n8n || undefined,
    quick: opts.quick ? { json: opts.quick.json, inputs: opts.quick.inputs } : undefined,
    // Started while Chief works for a bot message (its own turn, or handling a linked agent's report).
    botMessageIds: pmLinks.length ? [...pmLinks] : undefined,
    projectId: project?.id,
    taskId: opts.taskId,
    cwd,
    prompt: opts.prompt,
    status: 'queued',
    activity: 'Waiting for a free slot',
  });
  state.agents.push(agent);
  addEvent(agent.id, { kind: 'manager', text: opts.quick?.shown ?? opts.prompt });
  const task = state.tasks.find((t) => t.id === opts.taskId);
  if (task && task.status === 'todo') {
    task.status = 'in_progress';
    task.updatedAt = Date.now();
  }
  changed();
  schedule();
  return agent;
}

/** Send a follow-up to a worker. Resumes it if idle, queues the message if it is mid-turn. */
export function messageAgent(id: string, text: string, from: 'user' | 'manager', mode: 'continue' | 'fresh' = 'continue') {
  const agent = getAgent(id);
  if (!agent || agent.role !== 'worker') throw new Error(`No worker agent with id ${id}`);
  addEvent(id, { kind: from, text });
  if (agent.status === 'running' || agent.status === 'queued') {
    inbox.set(id, [...(inbox.get(id) ?? []), text]);
    const busy = agent.status === 'running' ? 'queued: the agent is mid-turn and will get this when it finishes' : 'queued';
    return mode === 'fresh' ? `${busy} (in its current conversation: a fresh start only works on an idle agent)` : busy;
  }
  // A fresh conversation: the brief (startTurn adds it when nothing is resumed), the earlier
  // report and the follow-up, without the long or off-track history.
  if (mode === 'fresh' && !agent.quick) {
    if (agent.sessionId) agent.savedSessions = { ...agent.savedSessions, [agent.provider]: { id: agent.sessionId, live: !!agent.sessionLive, at: Date.now() } };
    agent.sessionId = undefined;
    agent.sessionLive = false;
    text = `(Note from Chief: this is a fresh conversation about the task above. The work from before is in the folder; your earlier report is below. Check the files rather than trusting the report blindly.)\n\n<your_earlier_report>\n${agent.result || '(none)'}\n</your_earlier_report>\n\nFollow-up: ${text}`;
    addEvent(id, { kind: 'notice', text: 'Started a fresh conversation with the brief, its earlier report and this follow-up.' });
  }
  // Carrying on after it was stopped (a restart, a limit, the Stop button) or failed: say what's
  // already been done, so nothing with outside effects happens twice.
  if (agent.status === 'stopped' || agent.status === 'failed') {
    const done = doneFor(agent);
    if (done) text = `(Note from Chief: ${done})\n\n${text}`;
  }
  if (!routeAround(agent)) {
    inbox.set(id, [...(inbox.get(id) ?? []), text]);
    return `queued: ${usedUp(agent.provider)} and no other provider can take over; the agent starts again ${resumesWhen(agent.provider)}`;
  }
  if (!canStart(agent)) {
    inbox.set(id, [...(inbox.get(id) ?? []), text]);
    agent.status = 'queued';
    agent.activity = 'Waiting for a free slot';
    changed();
    return 'queued: waiting for a free slot';
  }
  startTurn(agent, text);
  return 'delivered: the agent has resumed';
}

export function stopAgent(id: string) {
  const agent = getAgent(id);
  if (!agent) throw new Error(`No agent with id ${id}`);
  inbox.delete(id);
  cancelFor(id);
  const h = handles.get(id);
  if (h) {
    stopping.add(id);
    h.stop();
  } else if (agent.status === 'running') {
    // Still taking its before-snapshot; it stops instead of starting.
    stopping.add(id);
  } else if (agent.status === 'queued') {
    agent.status = 'stopped';
    agent.activity = '';
    agent.endedAt = Date.now();
    changed();
  }
}

export function deleteAgent(id: string) {
  if (id === 'pm') throw new Error('The PM cannot be removed');
  stopAgent(id);
  state.agents = state.agents.filter((a) => a.id !== id);
  deleteEvents(id);
  changed();
}

/** Start the PM over with a blank conversation. Projects, tasks and memory are kept. */
export function resetPM() {
  const p = pm();
  if (turnTaken('pm')) stopAgent('pm');
  pmInbox.length = 0;
  changed();
  p.sessionId = undefined;
  p.sessionLive = false;
  p.turns = 0;
  p.result = '';
  p.error = '';
  // The old conversation is kept in the archive, not deleted: the memory review still reads it.
  archiveEvents('pm');
  changed();
  bus.emit('reset', 'pm');
}

/** A message from the user. With `playbook` (typed as /name), Chief is told to follow it. */
export function userMessage(text: string, playbook?: string) {
  if (playbook && !state.playbooks.some((p) => p.slug === playbook)) throw new Error(`There's no playbook called /${playbook}. Type / to see them.`);
  addEvent('pm', { kind: 'user', text, playbook });
  queuePM({
    kind: 'user',
    text: playbook ? `[The user picked the playbook "${playbook}" for this: read it with get_playbook and follow it, adapting where this case differs.]\n\n${text}` : text,
  });
  pmPump();
}

function notifyPM(text: string, label: string, links?: string[]) {
  addEvent('pm', { kind: 'notice', text: label });
  queuePM({ kind: 'update', text, links: links?.length ? links : undefined });
  // Agents often finish in clusters; give them a moment so the PM handles them in one turn.
  if (!pmTimer)
    pmTimer = setTimeout(() => {
      pmTimer = null;
      pmPump();
    }, 1200);
}

/** After a restart: carry on with whatever was waiting for Chief. */
/** After a restart: carry on with the workers it interrupted (Settings › Models). Each is resumed at
 *  most once per interruption, only if it was active in the last 6 hours, and is told what's already
 *  been done so nothing with outside effects happens twice. */
export function resumeInterrupted(now = Date.now()): string[] {
  const resumed: string[] = [];
  for (const a of state.agents) {
    if (a.role !== 'worker' || a.quick || !a.interruptedAt) continue;
    const recent = now - a.interruptedAt < 6 * 3_600_000;
    const at = a.interruptedAt;
    a.interruptedAt = undefined;
    if (!state.settings.resumeAfterRestart || !recent || a.autoResumed || a.status !== 'stopped') continue;
    a.autoResumed = true;
    messageAgent(
      a.id,
      `Chief restarted while you were working (last active ${fmtTime(at)}), so your last step may not have finished. Check what's already done in the folder, then carry on with the task. Don't redo anything with outside effects that's already done.`,
      'manager',
    );
    resumed.push(a.name);
  }
  if (resumed.length) {
    addEvent('pm', { kind: 'notice', text: `Resumed ${resumed.length} agent${resumed.length > 1 ? 's' : ''} interrupted by the restart: ${resumed.join(', ')}` });
    notePM(`Chief restarted, and these agents that were working were resumed automatically: ${resumed.join(', ')}. You'll get their reports as usual.`);
  }
  changed();
  return resumed;
}

export function resumePM() {
  if (!pmInbox.length) return;
  addEvent('pm', { kind: 'notice', text: `Picked up ${pmInbox.length} waiting message${pmInbox.length === 1 ? '' : 's'} from before Chief restarted` });
  changed();
  pmPump();
}

/** Tell Chief something and start a turn for it (e.g. an n8n run that finished). */
export const tellPM = (text: string, label: string) => notifyPM(text, label);

/** A schedule came due: hand Chief its instructions. */
export function wakePM(text: string, label: string) {
  addEvent('pm', { kind: 'notice', text: label });
  queuePM({ kind: 'scheduled', text });
  pmPump();
}

/** What Chief was working on in its current turn, to hand to another provider if this one runs out. */
let pmItems: typeof pmInbox = [];
let pmHeldSince = 0;
/** Chief's last turn was cut off by a usage limit and its request is being tried again. */
let pmRetry = false;

/** A turn has started (or is getting its model ready) for this agent. */
const turnTaken = (id: string) => handles.has(id) || preparing.has(id);

function pmPump() {
  if (turnTaken('pm') || !pmInbox.length) return;
  const p = pm();
  const chosen = state.settings.pmProvider;
  // Chief's own provider is out of usage: run on another one for now, or wait for the reset.
  const want = isLimited(chosen) ? fallbackFor(p, chosen) ?? chosen : chosen;
  if (isLimited(want)) {
    if (!pmHeldSince) {
      pmHeldSince = Date.now();
      addEvent('pm', { kind: 'notice', text: `${usedUp(want)}${state.settings.fallback === 'off' ? '' : ' and no other provider can take over'}. Chief will answer ${resumesWhen(want)}.` });
      changed();
    }
    return;
  }
  pmHeldSince = 0;
  // Bot messages get turns of their own, so what a bot asked never mixes with what you asked, and
  // those turns can run without your email and calendar.
  const firstBot = pmInbox[0].kind === 'bot';
  const n = pmInbox.findIndex((i) => (i.kind === 'bot') !== firstBot);
  const items = pmInbox.splice(0, n < 0 ? pmInbox.length : n);
  changed();
  newTurn();
  pmItems = items;
  pmBotIds = items.flatMap((i) => (i.bot ? [i.bot.id] : []));
  // Follow-up work counts for the bot too, unless the user's own messages are in the same turn
  // (then what Chief starts may be for the user).
  pmLinks = firstBot ? [...pmBotIds] : items.some((i) => i.kind === 'user') ? [] : [...new Set(items.flatMap((i) => i.links ?? []))];
  pmTrigger = firstBot ? 'bot' : items.some((i) => i.kind === 'user') ? 'user' : items.some((i) => i.kind === 'scheduled') ? 'scheduled' : 'update';
  let moved = '';
  if (p.provider !== want) {
    const from = p.provider;
    if (want !== chosen || isLimited(from)) switchProvider(p, want as RealProvider);
    else {
      // Back on the chosen provider (limit reset, or the setting changed).
      if (p.sessionId) p.savedSessions = { ...p.savedSessions, [from]: { id: p.sessionId, live: !!p.sessionLive, at: Date.now() } };
      const back = p.savedSessions?.[want];
      const fresh = !back || Date.now() - back.at > 86_400_000;
      p.provider = want;
      p.sessionId = fresh ? undefined : back.id;
      p.sessionLive = fresh ? false : back.live;
      if (from !== 'mock') handoff.set(p.id, from);
    }
  }
  const from = handoff.get(p.id);
  const retry = pmRetry;
  pmRetry = false;
  const partly = retry
    ? ' Your previous attempt at the request below was cut off by the limit and may have partly run: check the state (agents, tasks) before starting anything again, so nothing is done twice.'
    : '';
  if (!from && retry) moved = `Your last turn was cut off when the usage limit ran out; it has reset now.${partly}`;
  if (from) {
    handoff.delete(p.id);
    const since = p.sessionLive ? p.savedSessions?.[from]?.at ?? 0 : 0;
    const users = new Set(items.filter((i) => i.kind === 'user').map((i) => i.text));
    const chat = readEvents('pm')
      .filter((e) => e.ts >= since && ((e.kind === 'user' && !users.has(e.text ?? '')) || (e.kind === 'text' && !e.parentToolId)))
      .slice(-12)
      .map((e) => `${e.kind === 'user' ? (e.from ? `Bot "${e.from}"` : 'User') : 'Chief'}: ${(e.text ?? '').length > 800 ? e.text!.slice(0, 800) + '…' : e.text}`);
    const why = isLimited(from) ? `${usedUp(from)}, so you are now running on ${PROVIDER_NAME[p.provider]}` : `You are back on ${PROVIDER_NAME[p.provider]}`;
    moved = `${why}. ${p.sessionLive ? 'This is your earlier conversation there; what was said since you left it is below.' : 'This is a fresh conversation, so here is the recent chat with the user for context.'}${partly}${chat.length ? `\n\n${chat.join('\n\n')}` : ''}`;
  }
  p.model = (p.provider === chosen ? (p.provider === 'local' ? localModel() : state.settings.pmModel) : p.provider === 'local' ? localModel() : '') || undefined;
  // A long conversation remembers tool descriptions from earlier; after an update, say so.
  const toolNote =
    p.sessionLive && toolsVersion && p.toolsVersion !== toolsVersion
      ? [
          'Chief was updated and your tools changed since earlier in this conversation. Descriptions and options you saw before may be out of date: load the current definitions again (ToolSearch, if they are deferred) and go by those. Tools may also have been added, such as run_quick for fast text jobs on the local model, and the playbook tools (list_playbooks, get_playbook, save_playbook, update_playbook).',
        ]
      : [];
  if (toolsVersion) p.toolsVersion = toolsVersion;
  startTurn(
    p,
    pmPrompt(
      state,
      items.filter((i) => i.kind === 'user').map((i) => i.text),
      [...(moved ? [moved] : []), ...toolNote, ...items.filter((i) => i.kind === 'update').map((i) => i.text)],
      items.filter((i) => i.kind === 'scheduled').map((i) => i.text),
      items.flatMap((i) => (i.bot ? [i.bot] : [])),
    ),
  );
}

/** A bot sent Chief a message: it shows in the chat, marked with the bot's name. */
onBotMessage((m) => {
  addEvent('pm', { kind: 'user', text: m.text, from: m.from });
  queuePM({ kind: 'bot', text: m.text, bot: m });
  pmPump();
});

// A bot request is still being worked on while any agent started for it is running or queued,
// or Chief has its report still to handle (it may start follow-up work).
onBotBusy(
  (id) =>
    state.agents.some((a) => a.botMessageIds?.includes(id) && (a.status === 'running' || a.status === 'queued')) ||
    pmInbox.some((i) => i.links?.includes(id) || i.bot?.id === id) ||
    // Set for the whole PM turn, including its start-up, and cleared when it ends.
    pmLinks.includes(id),
);

function finishBotTurn(ok: boolean, text: string) {
  if (!pmBotIds.length) return;
  answerBot(pmBotIds, text, ok);
  pmBotIds = [];
}

const stopping = new Set<string>();

function startTurn(agent: Agent, message: string, retried = false) {
  const now = Date.now();
  const project = state.projects.find((p) => p.id === agent.projectId);
  if (viaClaude(agent) && !agent.sessionId && !agent.quick) agent.sessionId = randomUUID();
  const resume = agent.quick ? false : viaClaude(agent) ? !!agent.sessionLive : !!agent.sessionId;
  // A worker that moved provider: say why, and that some of the work may be done already.
  const movedFrom = agent.role === 'worker' ? handoff.get(agent.id) : undefined;
  if (movedFrom) handoff.delete(agent.id);
  // A quick job is a single chat call: never handed over with a <handoff>.
  const handingOver = !!movedFrom && !agent.quick;
  const note = handingOver
    ? `(Note from Chief: this work started on ${PROVIDER_NAME[movedFrom!]}, which stopped when its usage limit ran out. You're taking over in the same folder${resume ? '' : ' with a fresh conversation'}: check what's already done there before redoing anything, then carry on.${doneFor(agent) ? ` ${doneFor(agent)}` : ''})`
    : '';
  // A worker with no conversation to resume needs its original brief again (inside the <handoff>
  // block when there is one).
  const compose = (handover: string) =>
    agent.quick
      ? // No conversation to resume: a follow-up gets the job, the earlier answer and the new ask.
        message
        ? `${agent.prompt}\n\n<your_earlier_answer>\n${agent.result}\n</your_earlier_answer>\n\nFollow-up from Chief: ${message}`
        : agent.prompt
      : agent.role === 'worker' && !resume
        ? [handover.startsWith('<handoff>') ? '' : agent.prompt, handover, message].filter(Boolean).join('\n\n')
        : [handover, message].filter(Boolean).join('\n\n');
  let prompt = compose(note);
  agent.status = 'running';
  agent.activity = 'Starting…';
  agent.error = '';
  agent.startedAt = now;
  if (agent.role === 'worker' && !agent.quick) turnInfo.set(agent.id, { at: now, tools0: agent.toolCalls });
  agent.endedAt = undefined;
  agent.updatedAt = now;
  agent.subagents = agent.subagents.filter((s) => s.done);
  changed();

  let result: Extract<Norm, { kind: 'result' }> | null = null;
  let lastText = '';
  let lastError = '';
  let limit: Extract<Norm, { kind: 'limit' }> | null = null;

  const onEvent = (n: Norm) => {
    agent.updatedAt = Date.now();
    // Once the model has answered, the CLI has a transcript on disk that a later turn can resume.
    if (viaClaude(agent) && !agent.quick && (n.kind === 'text' || n.kind === 'tool')) agent.sessionLive = true;
    switch (n.kind) {
      case 'model':
        agent.activeModel = n.model;
        if (agent.provider === 'local') state.settings.lastLocalModel = n.model;
        break;
      case 'session':
        agent.sessionId = n.sessionId;
        agent.sessionLive = true;
        break;
      case 'delta':
        bus.emit('delta', { agentId: agent.id, text: n.text });
        return;
      case 'text':
        if (!n.parent) {
          lastText = n.text;
          agent.activity = 'Writing…';
        }
        addEvent(agent.id, { kind: 'text', text: n.text, parentToolId: n.parent });
        break;
      case 'thinking':
        if (!n.parent) agent.activity = 'Thinking…';
        addEvent(agent.id, { kind: 'thinking', text: n.text, parentToolId: n.parent });
        break;
      case 'tool': {
        agent.toolCalls++;
        checkLimits(agent);
        const d = describeTool(n.name, n.input);
        agent.activity = d.detail ? `${d.label} · ${d.detail}` : d.label;
        if (!n.parent && (n.name === 'Agent' || n.name === 'Task'))
          agent.subagents.push({ id: n.toolId, label: d.detail || 'Subagent', done: false });
        addEvent(agent.id, { kind: 'tool', toolId: n.toolId, toolName: n.name, input: n.input, parentToolId: n.parent });
        break;
      }
      case 'tool_result': {
        const sub = agent.subagents.find((s) => s.id === n.toolId);
        if (sub) sub.done = true;
        addEvent(agent.id, { kind: 'tool_result', toolId: n.toolId, text: n.output, isError: n.isError, parentToolId: n.parent });
        break;
      }
      case 'todos':
        agent.todos = n.todos;
        break;
      case 'result':
        result = n;
        // Claude Code prices every model as if it were Anthropic's; a local model costs nothing.
        if (agent.provider !== 'local') agent.costUsd += n.costUsd ?? 0;
        agent.tokensIn += n.tokensIn ?? 0;
        agent.tokensOut += n.tokensOut ?? 0;
        break;
      case 'error':
        lastError = n.text;
        break;
      case 'limit':
        limit = n;
        return;
    }
    changed();
  };

  // Before the agent starts: workers can change files, so their folder is snapshotted (the PM
  // can't edit anything), and a local model needs LM Studio up with the model loaded.
  const prep: Promise<unknown>[] = [];
  let prepError = '';
  // A quick job can't change files: no snapshot.
  if (agent.role === 'worker' && !retried && !agent.quick) prep.push(beforeSnapshot(agent));
  // Taking over from another provider: the structured <handoff> replaces the short note.
  if (handingOver)
    prep.push(
      handoffBlock(agent, movedFrom!, !resume)
        .then((b) => {
          prompt = compose(b);
          addEvent(agent.id, { kind: 'notice', text: `Handed over with the brief, ${agent.todos?.length ? `${agent.todos.length} steps, ` : ''}the folder's changes and its last tool calls.` });
        })
        .catch((e) => console.error('[chief] handoff failed for', agent.id, e?.message ?? e)),
    );
  const base = state.settings.localBaseUrl;
  if (agent.provider === 'local' && isLocalLmStudio(base)) {
    const wanted = state.settings.localModel || (agent.role === 'worker' ? agent.model : '') || localModel();
    prep.push(
      ensureLocal(base, wanted, (step) => {
        agent.activity = step;
        changed();
      })
        .then(async () => {
          state.health.local = await localHealth(base);
          if (agent.role === 'pm') agent.model = localModel() || undefined;
        })
        .catch((e) => (prepError = `Couldn't get LM Studio ready: ${e?.message ?? e}`)),
    );
  }
  if (!prep.length) launch();
  else {
    // The turn is taken from now on, though its process starts only once the prep is done:
    // Chief mustn't start a second turn while LM Studio loads (that can take a minute).
    preparing.add(agent.id);
    Promise.all(prep).finally(() => {
      preparing.delete(agent.id);
      if (stopping.delete(agent.id)) {
        // A limit reached while it was still getting ready: reported like any other limit stop.
        const reason = limitStops.get(agent.id);
        if (reason) {
          limitStops.delete(agent.id);
          turnInfo.delete(agent.id);
          return failBeforeStart(agent, `Stopped at ${reason} (Settings › Models), before it started. Decide whether it needs more room: message it to continue, or narrow the job.`);
        }
        agent.status = agent.role === 'pm' ? 'done' : 'stopped';
        agent.activity = '';
        agent.endedAt = Date.now();
        if (agent.role === 'worker') addEvent(agent.id, { kind: 'result', text: 'Stopped', isError: true });
        changed();
        return agent.role === 'pm' ? pmPump() : schedule();
      }
      if (prepError) return failBeforeStart(agent, prepError);
      launch();
    });
  }

  function launch() {
  const handle = runTurn({
    provider: agent.provider,
    role: agent.role,
    maxBudgetUsd: agent.role === 'worker' && !agent.quick ? state.settings.agentLimits.costUsd : undefined,
    prompt,
    systemPrompt: agent.role === 'pm' ? PM_SYSTEM : workerSystem(agent, project),
    cwd: agent.cwd,
    sessionId: agent.sessionId,
    resume,
    model: (agent.role === 'worker' ? agent.model || workerDefaultModel(agent.provider) : agent.model) || undefined,
    localBaseUrl: state.settings.localBaseUrl,
    // Chief reads email and calendar itself; a worker only gets what it was granted, and only on Claude.
    gate: agent.provider === 'codex' || agent.quick ? null : gateFor(agent),
    n8nUrl: agent.provider === 'claude' ? n8nProxyFor(agent) : null,
    quick: agent.quick ? { json: agent.quick.json } : undefined,
    // Claude Code gives up on a tool call after a minute unless told otherwise; approvals wait longer.
    approvalWaitMs: (Math.max(1, state.settings.approvalTimeoutMin) + 5) * 60_000,
    // Connectors: claude.ai-only ones load inside Claude Code (access); the rest come through
    // Chief's proxy (connectorsUrl), for any provider. Chief itself reads; workers get their grants.
    access:
      agent.role === 'pm'
        ? inBotTurn()
          ? []
          : pmAccess()
        : (agent.access ?? []).filter((a) => !grantProblem(a, state.settings.approvals !== 'off')),
    connectorsUrl: agent.quick ? null : agent.role === 'pm' ? (inBotTurn() || !pmAccess().length ? null : connectorsUrlFor(agent)) : hubGrants(agent.access).length ? connectorsUrlFor(agent) : null,
    autonomy: state.settings.autonomy,
    mcpUrl,
    webMcpUrl,
    onEvent,
    callTool,
  });
  handles.set(agent.id, handle);

  handle.done.then(({ code, stderr }) => {
    handles.delete(agent.id);
    // Its turn is over, so nothing is waiting on an answer any more: clear its open approvals
    // (e.g. a tool call that gave up waiting) instead of leaving them in the user's inbox.
    if (agent.role === 'worker') cancelFor(agent.id);
    if (agent.role === 'worker' && !agent.quick) void afterSnapshot(agent);
    const stoppedByUser = stopping.delete(agent.id);
    const res = result as Extract<Norm, { kind: 'result' }> | null;
    // A limit (Settings › Models) ended the turn: Chief's own stop, or Claude Code's budget cap.
    const budgetHit = agent.role === 'worker' && !stoppedByUser && /max[_ -]?budget|budget (limit|exceeded)|exceeded.*budget/i.test(`${res?.text ?? ''} ${lastError} ${stderr ?? ''}`);
    const limitReason = limitStops.get(agent.id) ?? (budgetHit ? `the cost limit of $${state.settings.agentLimits.costUsd} per turn` : '');
    limitStops.delete(agent.id);
    turnInfo.delete(agent.id);
    const wasStopped = stoppedByUser && !limitReason;
    const ok = !wasStopped && !limitReason && !!res && !res.isError;
    const failure = limitReason
      ? `Stopped at ${limitReason} (Settings › Models). Decide whether it needs more room: message it to continue (a new turn gets a fresh allowance), or narrow the job.`
      : ok || wasStopped
        ? ''
        : res?.text || lastError || stderr || `The agent process exited with code ${code} before finishing.`;

    // It worked, so whatever limit Chief thought this provider had is over.
    if (ok && isLimited(agent.provider)) clearLimit(agent.provider);
    // The subscription's usage limit is used up: move the work to another provider, or hold it.
    const lim = limit as Extract<Norm, { kind: 'limit' }> | null;
    if (!ok && !wasStopped && !limitReason && agent.provider !== 'mock' && (lim || isLimitText(failure) || isLimitText(lastError))) {
      limitHit(agent, { resetsAt: lim?.resetsAt, kind: lim?.type, text: [failure, lastError].find(isLimitText) || failure });
      agent.activity = '';
      agent.subagents.forEach((s) => (s.done = true));
      if (agent.role === 'pm') {
        agent.status = 'done';
        changed();
        // Try the same request again, on another provider if there is one; pmPump decides.
        pmInbox.unshift(...pmItems);
        pmRetry = true;
        return pmPump();
      }
      const to = fallbackFor(agent);
      if (to) {
        switchProvider(agent, to);
        if (!canStart(agent)) {
          inbox.set(agent.id, [message, ...(inbox.get(agent.id) ?? [])].filter(Boolean));
          agent.status = 'queued';
          agent.activity = 'Waiting for a free slot';
          changed();
          return schedule();
        }
        return startTurn(agent, message, true);
      }
      // Nowhere to go: wait, and carry on (same conversation) once the limit resets.
      inbox.set(agent.id, ['Your usage limit stopped you partway through. It has reset now: check what you already did and carry on.', ...(message ? [message] : []), ...(inbox.get(agent.id) ?? [])]);
      agent.status = 'queued';
      agent.activity = waitingFor(agent.provider);
      addEvent(agent.id, { kind: 'notice', text: `${usedUp(agent.provider)}. This agent carries on when it resets.` });
      notePM(`Agent ${agent.id} "${agent.name}" stopped partway: ${usedUp(agent.provider)} and no other provider can take over${agent.access?.length ? ' (it has access to a connector that only works on Claude)' : ''}. It carries on by itself when the limit resets; nothing for you to do unless the user wants it sooner.`);
      changed();
      return schedule();
    }

    // The CLI and Chief can disagree about whether a session exists (e.g. a first turn that died
    // before the session was saved). Flip our belief and try once more.
    if (!ok && !wasStopped && !limitReason && !retried && viaClaude(agent)) {
      const missing = /no conversation found/i.test(failure);
      const taken = /already in use/i.test(failure);
      if (missing || taken) {
        agent.sessionLive = taken;
        if (missing) agent.sessionId = randomUUID();
        return startTurn(agent, message, true);
      }
    }

    agent.endedAt = Date.now();
    agent.updatedAt = agent.endedAt;
    agent.activity = '';
    agent.subagents.forEach((s) => (s.done = true));
    if (ok) {
      agent.status = 'done';
      agent.autoResumed = undefined;
      if (!agent.quick) agent.sessionLive = true;
      agent.turns++;
      agent.result = res!.text || lastText;
      addEvent(agent.id, { kind: 'result', text: 'Finished' });
    } else if (wasStopped) {
      agent.status = agent.role === 'pm' ? 'done' : 'stopped';
      if (agent.role === 'worker') addEvent(agent.id, { kind: 'result', text: 'Stopped', isError: true });
    } else {
      agent.status = 'failed';
      agent.error = failure;
      if (failure.trim() !== lastText.trim()) addEvent(agent.id, { kind: 'error', text: failure });
      addEvent(agent.id, { kind: 'result', text: 'Failed', isError: true });
    }
    changed();

    if (agent.role === 'pm') {
      finishBotTurn(ok, ok ? agent.result : wasStopped ? 'Stopped before answering.' : `Chief couldn't answer: ${agent.error}`);
      pmLinks = [];
      // Chief speaking up on its own (not answering you) is what you'd want to hear about.
      if (ok && pmTrigger !== 'user' && agent.result.trim())
        notify({
          title:
            pmTrigger === 'bot'
              ? `Chief answered ${[...new Set(pmItems.flatMap((i) => (i.bot ? [i.bot.from] : [])))].join(', ')}`
              : pmItems.some((i) => i.text.startsWith('Check-in ('))
                ? 'Chief check-in'
                : 'Chief',
          body: agent.result,
          reason: pmTrigger === 'scheduled' ? 'scheduled' : 'update',
        });
      return pmPump();
    }

    const pending = inbox.get(agent.id);
    if (!wasStopped && pending?.length) {
      inbox.delete(agent.id);
      return startTurn(agent, pending.join('\n\n'));
    }
    if (!wasStopped) emitAgent(agent);
    // Chief is waiting on this quick job in its run_quick call: the answer goes back there.
    const waiter = quickWaiters.get(agent.id);
    if (waiter) {
      quickWaiters.delete(agent.id);
      waiter(agent);
      return schedule();
    }
    if (!wasStopped) {
      const project = state.projects.find((p) => p.id === agent.projectId);
      const body = ok ? agent.result : agent.error;
      // FACT:, SHIPPED: and FLAG: lines in the report go into the project's notebook.
      const filed = ok && project && !agent.quick ? fileReport(agent, agent.result) : '';
      if (filed) addEvent(agent.id, { kind: 'notice', text: filed });
      notifyPM(
        `Agent ${agent.id} "${agent.name}"${project ? ` (project ${project.id} "${project.name}")` : ''}${agent.taskId ? ` on task ${agent.taskId}` : ''} ${ok ? 'finished' : 'FAILED'}.\n${ok ? 'Its report' : 'Error'}:\n${body.length > 8000 ? body.slice(0, 8000) + '\n… (truncated; use get_agent for more)' : body}${filed ? `\n\n(${filed})` : ''}`,
        `${agent.name} ${ok ? 'finished' : 'failed'}`,
        agent.botMessageIds,
      );
    }
    schedule();
  });
  }
}

/** A worker finished or failed: tell n8n, if the user wants that. */
function emitAgent(agent: Agent) {
  const project = state.projects.find((p) => p.id === agent.projectId);
  const ok = agent.status === 'done';
  // Following a playbook went wrong: its next check-in asks for a look.
  if (agent.status === 'failed' && agent.playbook && agent.role === 'worker' && !agent.quick)
    recordProblem(agent.playbook, `agent "${agent.name}" failed: ${(agent.error || 'no error given').replace(/\s+/g, ' ').slice(0, 150)}`);
  emit(ok ? 'agent.finished' : 'agent.failed', {
    title: `${agent.name} ${ok ? 'finished' : 'failed'}${project ? ` (${project.name})` : ''}`,
    text: ok ? agent.result : agent.error,
    path: `/?agent=${agent.id}`,
    agent: { id: agent.id, name: agent.name, status: agent.status, provider: agent.provider, project: project?.name },
  });
}

/** The agent couldn't even start (e.g. LM Studio wouldn't load). Report it like any failure. */
function failBeforeStart(agent: Agent, error: string) {
  agent.status = 'failed';
  agent.error = error;
  agent.activity = '';
  agent.endedAt = Date.now();
  addEvent(agent.id, { kind: 'error', text: error });
  addEvent(agent.id, { kind: 'result', text: 'Failed', isError: true });
  changed();
  if (agent.role === 'pm') {
    finishBotTurn(false, `Chief couldn't start: ${error}`);
    pmLinks = [];
    return pmPump();
  }
  emitAgent(agent);
  const waiter = quickWaiters.get(agent.id);
  if (waiter) {
    quickWaiters.delete(agent.id);
    waiter(agent);
    return schedule();
  }
  notifyPM(`Agent ${agent.id} "${agent.name}" FAILED before starting.\nError:\n${error}`, `${agent.name} failed`, agent.botMessageIds);
  schedule();
}

const othersIn = (a: Agent) => state.agents.some((o) => o.id !== a.id && o.role === 'worker' && o.status === 'running' && o.cwd === a.cwd);

async function beforeSnapshot(agent: Agent) {
  try {
    const snap = await snapshot(agent.cwd, `Before ${agent.name} (${agent.id})`);
    // A fresh record on the first turn, or once earlier changes were undone; later turns add to it.
    if (!agent.edits || agent.edits.undone || agent.edits.error) agent.edits = { before: snap, after: snap, files: [], overlap: false };
    if (othersIn(agent)) agent.edits.overlap = true;
  } catch (e: any) {
    agent.edits = { before: '', after: '', files: [], overlap: false, error: `Couldn't snapshot the folder: ${e?.message ?? e}` };
    console.error('[chief] snapshot failed for', agent.id, e?.message ?? e);
  }
  changed();
}

async function afterSnapshot(agent: Agent) {
  const ed = agent.edits;
  if (!ed || ed.error || !ed.before) return;
  try {
    ed.after = await snapshot(agent.cwd, `After ${agent.name} (${agent.id})`);
    ed.files = await changes(agent.cwd, ed.before, ed.after);
    if (othersIn(agent)) ed.overlap = true;
  } catch (e: any) {
    ed.error = `Couldn't snapshot the folder: ${e?.message ?? e}`;
  }
  changed();
}

/** Put the files a worker changed back the way they were before it started. */
export async function undoAgent(id: string) {
  const agent = getAgent(id);
  const ed = agent?.edits;
  if (!agent || !ed || ed.error || !ed.before) throw new Error('No snapshot of this agent’s changes');
  if (agent.status === 'running' || agent.status === 'queued') throw new Error('Stop the agent before undoing its changes');
  if (ed.undone) throw new Error('Already undone');
  if (!ed.files.length) throw new Error('This agent didn’t change any files');
  const now = await snapshot(agent.cwd, `Before undoing ${agent.name} (${agent.id})`);
  const paths = ed.files.map((f) => f.path);
  const since = new Set((await changes(agent.cwd, ed.after, now)).map((f) => f.path));
  const restored = await restore(agent.cwd, ed.before, paths);
  ed.undone = { at: Date.now(), snapshot: now };
  addEvent(agent.id, { kind: 'notice', text: `You undid this agent’s changes (${restored} file${restored === 1 ? '' : 's'})` });
  notePM(`The user undid the file changes of agent ${agent.id} "${agent.name}": ${paths.slice(0, 20).join(', ')}${paths.length > 20 ? ', …' : ''} are back to how they were before it started. Treat its work as not done unless the user says otherwise.`);
  changed();
  return { restored, changedSince: paths.filter((p) => since.has(p)) };
}

/** Reapply changes that were undone. */
export async function redoAgent(id: string) {
  const agent = getAgent(id);
  const ed = agent?.edits;
  if (!agent || !ed?.undone) throw new Error('Nothing to redo');
  const restored = await restore(agent.cwd, ed.undone.snapshot, ed.files.map((f) => f.path));
  ed.undone = undefined;
  addEvent(agent.id, { kind: 'notice', text: `You put this agent’s changes back (${restored} file${restored === 1 ? '' : 's'})` });
  notePM(`The user put back the file changes of agent ${agent.id} "${agent.name}" that they had undone.`);
  changed();
  return { restored };
}

/** Tell Chief something on its next turn without starting one. */
function notePM(text: string) {
  queuePM({ kind: 'update', text });
}
onPMNote(notePM);

/** Compact view of an agent for the PM. */
export function agentBrief(a: Agent, tail = 12) {
  const events = readEvents(a.id);
  const recent = events
    .filter((e) => !e.parentToolId && (e.kind === 'tool' || e.kind === 'text' || e.kind === 'error'))
    .slice(-tail)
    .map((e) => {
      if (e.kind === 'tool') {
        const d = describeTool(e.toolName!, e.input);
        return `tool: ${d.label}${d.detail ? ' · ' + d.detail : ''}`;
      }
      return `${e.kind}: ${(e.text ?? '').replace(/\s+/g, ' ').slice(0, 400)}`;
    });
  return {
    id: a.id,
    name: a.name,
    provider: a.provider,
    status: a.status,
    project_id: a.projectId,
    task_id: a.taskId,
    doing_now: a.activity || undefined,
    plan: a.todos.length ? a.todos.map((t) => `[${t.status}] ${t.text}`) : undefined,
    report: a.result || undefined,
    files_changed: a.edits?.files.length
      ? `${a.edits.undone ? 'UNDONE by the user: ' : ''}${a.edits.files.slice(0, 40).map((f) => `${f.status} ${f.path}`).join(', ')}${a.edits.files.length > 40 ? ', …' : ''}`
      : undefined,
    error: a.error || undefined,
    turns: a.turns,
    tool_calls: a.toolCalls,
    recent_activity: recent,
  };
}

export const isBusy = (id: string) => handles.has(id) || preparing.has(id);

const quickWaiters = new Map<string, (a: Agent) => void>();
/** Wait for a quick job to finish, up to `ms`. Null if it's still going (Chief then gets the usual
 *  update when it finishes). */
export function awaitAgent(id: string, ms: number): Promise<Agent | null> {
  const a = getAgent(id);
  if (a && a.status !== 'running' && a.status !== 'queued') return Promise.resolve(a);
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      quickWaiters.delete(id);
      resolve(null);
    }, ms);
    quickWaiters.set(id, (done) => {
      clearTimeout(t);
      resolve(done);
    });
  });
}

// A limit ran out: held work can go again.
whenReset(() => {
  schedule();
  pmPump();
});
/** The user says try again now (or changed the fallback setting). */
export function retryLimited(provider?: Provider) {
  if (provider) clearLimit(provider);
  schedule();
  pmPump();
}
