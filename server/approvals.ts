// The approval inbox. Before a worker's tool call, Claude Code asks Chief (a PreToolUse hook);
// Chief's rules flag the risky ones, Claude Code then hands those to Chief's approval tool (its
// permission prompt tool), and Chief holds that call until the user answers or the wait times out.
import { randomBytes } from 'node:crypto';
import { isAcpId } from '../shared/acp.ts';
import type { Agent, Approval } from '../shared/types.ts';
import { addEvent, evId, changed, getAgent, state, uid } from './store.ts';
import { check, describeConnectorCall, ruleKey, ruleKeys } from './policy.ts';
import { notify } from './notify.ts';
import { setMode } from './n8n.ts';
import { actionKey, findRepeat, record, repeatNote } from './ledger.ts';
import { applyEdit, describeEdit } from '../shared/approvalEdit.ts';
import { isHostedId as isHosted } from '../shared/hosted.ts';
import { setDescriber, useApprovals } from './connectorHub.ts';

const KEEP_DECIDED = 60;
/** Each waiting approval's fingerprint, recorded in the ledger if it's approved. */
const pendingKeys = new Map<string, { key: string; summary: string; taskId?: string }>();

let base = '';
/** Chief's own address, set once the server knows its port. */
export const setBase = (url: string) => (base = url);

/** One secret per agent per turn, in its hook, approval-tool, connector, n8n and browser URLs, so
 *  they can't be called for another agent, and stop working when the turn ends or is stopped (a URL
 *  seen in a log or a process list is no use afterwards). The next turn gets a new one. */
const tokens = new Map<string, string>();
const byToken = new Map<string, string>();
export function tokenFor(agentId: string) {
  let t = tokens.get(agentId);
  if (!t) {
    t = randomBytes(18).toString('hex');
    tokens.set(agentId, t);
    byToken.set(t, agentId);
  }
  return t;
}
export const agentForToken = (t: string) => getAgent(byToken.get(t) ?? '');
function revokeToken(agentId: string) {
  const t = tokens.get(agentId);
  if (t) byToken.delete(t);
  tokens.delete(agentId);
}

/** The n8n tools for a worker Chief let build or fix workflows (served by Chief, see n8nproxy.ts). */
export function n8nProxyFor(agent: Agent): string | null {
  if (!agent.n8n || agent.role !== 'worker' || !base || state.settings.approvals === 'off') return null;
  return `${base}/mcp/n8n/${tokenFor(agent.id)}`;
}

/** The browser for a worker Chief gave it to (served through Chief, see browser.ts). With approvals
 *  off it still gets it, but browser.ts opens only the project's own pages there. */
export function browserProxyFor(agent: Agent): string | null {
  if (!agent.browser || agent.role !== 'worker' || agent.provider === 'codex' || isAcpId(agent.provider) || !base) return null;
  return `${base}/mcp/browser/${tokenFor(agent.id)}`;
}

/** Chief's connector proxy for this agent (connectorHub.ts): the tools it was granted, on any provider. */
export function connectorsUrlFor(agent: Agent): string | null {
  return base ? `${base}/mcp/connectors/${tokenFor(agent.id)}` : null;
}

/** What a worker needs to route permission requests to Chief. Empty when approvals are off. */
export function gateFor(agent: Agent): { gateUrl: string; hookCommand: string; codexHookUrl: string } | null {
  if (state.settings.approvals === 'off' || !base || agent.role !== 'worker') return null;
  const t = tokenFor(agent.id);
  return {
    gateUrl: `${base}/mcp/gate/${t}`,
    // Fast and dependency-free: Claude Code pipes the tool call in, Chief answers with a hook decision.
    hookCommand: `curl -s --max-time 10 -X POST -H 'Content-Type: application/json' --data-binary @- ${base}/hook/${t}`,
    // Codex's hook (codexGate.ts): blocked steps wait for a retry instead of the user.
    codexHookUrl: `${base}/hook/codex/${t}`,
  };
}

const allowedInProject = (agent: Agent, tool: string, input: unknown) => {
  const p = state.projects.find((p) => p.id === agent.projectId);
  return !!p?.allowRules?.includes(ruleKey(tool, input));
};

const careful = () => state.settings.autonomy === 'edits';

/** PreToolUse hook: tell Claude Code to ask (which reaches our approval tool) for risky steps.
 *  Anything else gets no opinion, so Claude Code's own judgement decides as before. */
export function hookDecision(agent: Agent, body: any): object {
  // After a step ran: if the user changed it before approving, tell the agent what ran.
  if (body?.hook_event_name === 'PostToolUse') {
    const a = state.approvals.find((x) => x.id === byToolUse.get(String(body?.tool_use_id ?? '')));
    if (!a?.editNote || a.agentId !== agent.id) return {};
    return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: editedMessage(a.editNote) } };
  }
  const tool = String(body?.tool_name ?? '');
  const input = body?.tool_input ?? {};
  if (!tool || allowedInProject(agent, tool, input)) return {};
  const v = check(tool, input, agent.cwd, careful());
  if (!v.ask) return {};
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: `Needs the user's OK: ${v.reason}` } };
}

/** An answer: allowed or not, and the changed input if the user edited the step first. */
export interface Answer {
  allow: boolean;
  message?: string;
  input?: Record<string, unknown>;
}
interface Waiter {
  resolve: (r: Answer) => void;
  timer: NodeJS.Timeout;
  promise: Promise<Answer>;
}

/** What an agent is told when its step ran in a changed form. */
export const editedMessage = (note: string) =>
  `The user changed this step before approving it (${note}). What ran is the changed version, not what you sent: take that into account, and don't redo the original.`;
const waiters = new Map<string, Waiter>();
/** Claude Code may ask twice for one tool call; both get the same answer. */
const byToolUse = new Map<string, string>();

function trim() {
  const decided = state.approvals.filter((a) => a.status !== 'pending');
  if (decided.length > KEEP_DECIDED) {
    const drop = new Set(decided.slice(0, decided.length - KEEP_DECIDED).map((a) => a.id));
    state.approvals = state.approvals.filter((a) => !drop.has(a.id));
  }
}

/** The approval tool: Claude Code calls it for every action that needs permission. */
export async function gate(agent: Agent, args: any): Promise<Answer> {
  const tool = String(args?.tool_name ?? '');
  const input = args?.input ?? {};
  const v = check(tool, input, agent.cwd, careful());
  // Local models, hosted providers and Careful mode send everything that needs permission here, not
  // just risky steps; the rules decide those. On Balanced, a call here means the hook or Claude
  // Code's own check wants a human, so it always goes to the user.
  const ruleDecides = agent.provider === 'local' || agent.provider === 'mock' || isAcpId(agent.provider) || isHosted(agent.provider) || careful();
  if ((ruleDecides && !v.ask) || allowedInProject(agent, tool, input)) return { allow: true };

  const toolUseId = String(args?.tool_use_id ?? '');
  const dup = toolUseId && byToolUse.get(toolUseId);
  if (dup && waiters.has(dup)) return waiters.get(dup)!.promise;

  return askUser(agent, { tool, summary: v.summary, reason: v.reason || 'Claude Code’s own safety check wants your OK', input, toolUseId });
}

/** ACP agents ask about every step (server/acp.ts): Chief's rules answer, and the inbox
 *  when they say a person should. The demo's simulated agents (mock.ts) ask the same way. None with
 *  approvals off: the runner refuses what would ask. */
export function permitFor(agent: Agent) {
  if (!(isAcpId(agent.provider) || agent.provider === 'mock') || !gateFor(agent)) return undefined;
  return (tool: string, input: Record<string, unknown>, id: string) => gate(agent, { tool_name: tool, input, tool_use_id: id });
}

let onAsk: ((a: Approval, agent: Agent) => void) | null = null;
/** Told about every new approval (Chief's events to n8n). */
export const onApprovalAsked = (fn: (a: Approval, agent: Agent) => void) => (onAsk = fn);

/** Put a step in the approval inbox and wait for the user's answer (or the timeout). */
export async function askUser(agent: Agent, q: { tool: string; summary: string; reason: string; input: unknown; toolUseId?: string }): Promise<Answer> {
  const now = Date.now();
  const timeoutMs = Math.max(1, state.settings.approvalTimeoutMin) * 60_000;
  // The same step done before (a retry, a provider switch, a restart)? Say so; the user still decides.
  const key = actionKey(q.tool, q.input);
  const repeat = repeatNote(findRepeat(key, { projectId: agent.projectId, agentId: agent.id }));
  const a: Approval = {
    id: uid('ap'),
    agentId: agent.id,
    projectId: agent.projectId,
    tool: q.tool,
    summary: repeat ? `Looks like a repeat: ${q.summary}` : q.summary,
    reason: repeat ? `${q.reason}. Careful: ${repeat}` : q.reason,
    input: q.input,
    status: 'pending',
    createdAt: now,
    expiresAt: now + timeoutMs,
  };
  state.approvals.push(a);
  pendingKeys.set(a.id, { key, summary: q.summary, taskId: agent.taskId });
  if (q.toolUseId) byToolUse.set(q.toolUseId, a.id);
  const before = agent.activity;
  if (agent.role === 'worker') agent.activity = `Waiting for your OK: ${a.summary}`;
  addEvent(evId(agent), { kind: 'notice', text: `Asked you: ${a.summary}` });
  changed();
  const project = state.projects.find((p) => p.id === agent.projectId);
  const who = agent.role === 'pm' ? 'Chief' : agent.name;
  notify({ title: 'Chief needs your OK', body: `${a.summary} (${who}${project ? `, ${project.name}` : ''}). ${a.reason}.`, reason: 'approval', url: '/?approvals', approvalId: a.id });
  try {
    onAsk?.(a, agent);
  } catch {
    /* events are best effort */
  }

  let resolve!: Waiter['resolve'];
  const promise = new Promise<Answer>((r) => (resolve = r));
  const timer = setTimeout(() => finish(a.id, 'expired', 'timeout'), timeoutMs);
  waiters.set(a.id, { resolve, timer, promise });
  const result = await promise;
  if (agent.activity.startsWith('Waiting for your OK')) agent.activity = before || 'Working…';
  changed();
  return result;
}

function finish(id: string, status: 'approved' | 'denied' | 'expired', by: Approval['decidedBy'], note = '') {
  const a = state.approvals.find((x) => x.id === id);
  const w = waiters.get(id);
  if (!a || a.status !== 'pending') return;
  a.status = status;
  a.decidedBy = by;
  a.decidedAt = Date.now();
  waiters.delete(id);
  // An approved step happens now: remember it, so a later identical one is flagged as a repeat.
  const k = pendingKeys.get(id);
  pendingKeys.delete(id);
  // What ran is the edited version, so that's what a repeat would look like.
  if (status === 'approved' && k)
    record({
      key: a.editedInput ? actionKey(a.tool, a.editedInput) : k.key,
      tool: a.tool,
      summary: a.editNote ? `${k.summary} (changed: ${a.editNote})` : k.summary,
      agentId: a.agentId,
      projectId: a.projectId,
      taskId: k.taskId,
      via: 'approved',
    });
  if (w) clearTimeout(w.timer);
  const agent = getAgent(a.agentId);
  const label = status === 'approved' ? (a.editNote ? 'You approved with changes' : 'You approved') : status === 'denied' ? 'You declined' : by === 'timeout' ? 'No answer in time for' : 'Cancelled';
  if (agent) addEvent(evId(agent), { kind: 'notice', text: `${label}: ${a.summary}${a.editNote ? ` (${a.editNote})` : ''}` });
  const skip =
    status === 'denied'
      ? `The user declined this step${note ? ` (“${note}”)` : ''}. Don't try it another way. Skip it, carry on with the rest, and say in your report that it was skipped.`
      : `No answer from the user in time, so this step was not done. Don't try it another way. Skip it, carry on with the rest, and say in your report that it was skipped and still needs the user's OK.`;
  w?.resolve(status === 'approved' ? { allow: true, input: a.editedInput as Record<string, unknown> | undefined } : { allow: false, message: skip });
  if (status !== 'approved' && agent && agent.role === 'worker' && by !== 'stopped')
    notePMHook?.(
      `${status === 'denied' ? 'The user declined' : 'Nobody approved in time'}: agent ${agent.id} "${agent.name}" wanted to ${a.summary.replace(/^Run: /, 'run ')}. It was told to skip that step. Don't mark the work done if that step mattered; ask the user if it's still needed.`,
    );
  trim();
  changed();
}

const emailsIn = (v: unknown) => new Set((JSON.stringify(v ?? '').match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []).map((x) => x.toLowerCase()));
const hostsIn = (v: unknown) => new Set([...JSON.stringify(v ?? '').matchAll(/\b(?:https?|ftp|wss?):\/\/([\w.-]+)/gi)].map((m) => m[1].toLowerCase()));
const pushTarget = (cmd: string) => /\bgit\s+push\b((?:\s+-{1,2}[\w-]+(?:=\S+)?)*)\s+([^\s;&|-][^\s;&|]*)/.exec(cmd)?.[2] ?? 'origin';

/** Does the edit make the step riskier than what was shown? Then it needs a second click.
 *  A new recipient, a new web address, a different git remote, or a risk Chief's rules didn't
 *  see in the original. */
export function editRisk(a: Approval, edited: Record<string, unknown>): string | null {
  const cwd = getAgent(a.agentId)?.cwd ?? process.cwd();
  if (a.tool.startsWith('mcp__claude_ai_Gmail__')) {
    const before = emailsIn([(a.input as any)?.to, (a.input as any)?.cc, (a.input as any)?.bcc]);
    const added = [...emailsIn([edited.to, edited.cc, edited.bcc])].filter((x) => !before.has(x));
    if (added.length) return `It now also goes to ${added.join(', ')}`;
  } else {
    const before = emailsIn(a.input);
    const added = [...emailsIn(edited)].filter((x) => !before.has(x));
    if (added.length) return `It now mentions ${added.join(', ')}`;
  }
  const hosts = hostsIn(a.input);
  const newHosts = [...hostsIn(edited)].filter((h) => !hosts.has(h));
  if (newHosts.length) return `It now reaches ${newHosts.join(', ')}`;
  if (a.tool === 'Bash') {
    const o = String((a.input as any)?.command ?? '');
    const e = String(edited.command ?? '');
    if (/\bgit\s+push\b/.test(e) && pushTarget(e) !== (/\bgit\s+push\b/.test(o) ? pushTarget(o) : '')) return `It now pushes to “${pushTarget(e)}”`;
  }
  const v0 = check(a.tool, a.input, cwd);
  const v1 = check(a.tool, edited, cwd);
  if (v1.ask && (!v0.ask || v1.reason !== v0.reason)) return v1.reason;
  return null;
}

/** Check an edit before approving it: the merged input, and whether it needs a second click. */
export function prepareEdit(id: string, edited: unknown): { input: Record<string, unknown>; risk: string | null; note: string } {
  const a = state.approvals.find((x) => x.id === id);
  if (!a) throw new Error('No such approval');
  if (a.status !== 'pending') throw new Error(`Already ${a.status}`);
  const input = applyEdit(a.tool, a.input, edited);
  return { input, risk: editRisk(a, input), note: describeEdit(a.input, input) };
}

/** The user's answer, from the app or phone. With `edited`, the step runs with those changes. */
export function decide(id: string, decision: 'approve' | 'deny', always = false, note = '', edited?: unknown) {
  const a = state.approvals.find((x) => x.id === id);
  if (!a) throw new Error('No such approval');
  if (a.status !== 'pending') throw new Error(`Already ${a.status}`);
  if (decision === 'approve' && edited !== undefined) {
    if (always) throw new Error('“Always allow” isn’t available for a step you changed; approve it once.');
    const p = prepareEdit(id, edited);
    if (p.note) {
      a.editedInput = p.input;
      a.editNote = p.note;
    }
    return finish(id, 'approved', 'user', note);
  }
  if (decision === 'approve' && always && (a.tool.startsWith('mcp__claude_ai_') || a.tool.startsWith('connector:')))
    throw new Error('Each change through a connector needs its own OK; “always allow” isn’t available for them.');
  if (decision === 'approve' && always && (a.tool === 'browser:upload' || a.tool === 'browser:secret')) throw new Error('Uploads and password or card fields need your OK each time.');
  if (decision === 'approve' && always && a.tool.startsWith('browser:chrome-')) throw new Error('In your own Chrome, each website needs your OK in each job.');
  if (decision === 'approve' && always && a.tool.startsWith('n8n-build:')) throw new Error('Building and changing n8n workflows needs your OK each time.');
  if (decision === 'approve' && always && a.tool.startsWith('n8n:')) {
    // For an n8n workflow, "always" means: this workflow runs without asking from now on.
    const id = (a.input as any)?.workflow_id;
    if (!id) throw new Error('Set this workflow to “Runs without asking” in Settings › Bots and n8n.');
    setMode(String(id), 'auto');
    a.always = true;
    return finish(a.id, 'approved', 'user', note);
  }
  if (decision === 'approve' && always) {
    const p = state.projects.find((p) => p.id === a.projectId);
    if (!p) throw new Error('“Always allow” needs a project; this agent has none. Approve it once instead.');
    p.allowRules = [...new Set([...(p.allowRules ?? []), ...ruleKeys(a.tool, a.input)])];
    a.always = true;
  }
  finish(id, decision === 'approve' ? 'approved' : 'denied', 'user', note);
}

/** An agent stopped or was removed: nothing it was waiting for can still happen. */
/** The agent's turn ended or was stopped: its open approvals expire and its URLs stop working. */
export function cancelFor(agentId: string) {
  for (const a of state.approvals) if (a.agentId === agentId && a.status === 'pending') finish(a.id, 'expired', 'stopped');
  revokeToken(agentId);
}

let notePMHook: ((text: string) => void) | null = null;
export const onPMNote = (fn: (text: string) => void) => (notePMHook = fn);

/** The approval tool as an MCP server (one tool, `approve`), at /mcp/gate/<token>. */
export async function gateRpc(agent: Agent, msg: any): Promise<object | null> {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result });
  if (msg.id === undefined) return null;
  switch (msg.method) {
    case 'initialize':
      return reply({ protocolVersion: msg.params?.protocolVersion ?? '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'gate', version: '0.1.0' } });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({
        tools: [
          {
            name: 'approve',
            description: 'Asks the user (through Chief) whether a tool call may run.',
            inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name'] },
          },
        ],
      });
    case 'tools/call': {
      const r = await gate(agent, msg.params?.arguments ?? {});
      // An edited step runs with the user's changes (Claude Code's updatedInput replaces the input).
      const out = r.allow ? { behavior: 'allow', updatedInput: r.input ?? msg.params?.arguments?.input ?? {} } : { behavior: 'deny', message: r.message ?? 'Not allowed.' };
      return reply({ content: [{ type: 'text', text: JSON.stringify(out) }] });
    }
    default:
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
}

// The connector proxy asks through the same inbox; an edited step's note goes back to the agent.
useApprovals({ ask: askUser, editedMessage, editNoteFor: (input) => state.approvals.find((x) => x.editedInput === input)?.editNote });
setDescriber(describeConnectorCall);
