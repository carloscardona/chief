// Approvals for Codex agents. Codex runs a hook before each tool call (its PreToolUse hook, added
// to every Codex run by providers.ts), but it gives up on a call after about a minute of waiting,
// so it can't wait for the user the way Claude Code does. Instead: a step Chief's rules flag goes
// into the approval inbox and is blocked at once with "waiting for the user's OK"; Codex is told
// to carry on and try the same step again later, and the retry gets the user's answer (allowed
// once, possibly as the user changed it, or refused). Anything unsure is refused, never allowed.
import path from 'node:path';
import type express from 'express';
import type { Agent } from '../shared/types.ts';
import { state } from './store.ts';
import { check, ruleKey } from './policy.ts';
import { actionKey } from './ledger.ts';
import { agentForToken, askUser, type Answer } from './approvals.ts';

const PRE = 'PreToolUse';
const deny = (reason: string) => ({ hookSpecificOutput: { hookEventName: PRE, permissionDecision: 'deny', permissionDecisionReason: reason } });
const allowAs = (command: string) => ({ hookSpecificOutput: { hookEventName: PRE, permissionDecision: 'allow', updatedInput: { command } } });

export const WAITING =
  "Needs the user's OK, and Chief has just asked them. Don't try to do it another way. Carry on with other work, or wait a minute (`sleep 60`), then run exactly the same step again: the answer comes back then.";
export const STILL_WAITING = "Still waiting for the user's OK. Carry on with other work, or wait a minute (`sleep 60`), then run exactly the same step again.";

/** What Chief's rules look at for one Codex call: the shell command, or each file a patch touches. */
export function stepsOf(tool: string, input: any, cwd: string): { tool: string; input: Record<string, unknown> }[] {
  if (tool === 'Bash') return [{ tool: 'Bash', input: { command: String(input?.command ?? '') } }];
  if (tool === 'apply_patch') {
    const patch = String(input?.command ?? input?.patch ?? '');
    const files = [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)].map((m) => (m[1] ?? m[2]).trim());
    // A patch whose files can't be read is checked as a write outside the project: it asks.
    if (!files.length) return [{ tool: 'Write', input: { file_path: path.resolve(cwd, '..', '?'), content: patch } }];
    return files.map((f) => ({ tool: 'Write', input: { file_path: path.resolve(cwd, f), content: patch } }));
  }
  // Chief's own tools (connectors, browser) ask through their own proxy; Codex's planning tools change nothing.
  return [];
}

/** Answers waiting for the retry, by turn (its secret link) and step. Used once. */
const asked = new Map<string, { answer?: Answer; at: number }>();
const DAY = 24 * 3600_000;

/** The hook's answer for one Codex tool call. `turn` is the turn's secret, so an answer never
 *  carries over to another turn. */
export function codexDecision(agent: Agent, turn: string, body: any, now = Date.now()): object {
  for (const [k, v] of asked) if (now - v.at > DAY) asked.delete(k);
  const tool = String(body?.tool_name ?? '');
  const input = body?.tool_input ?? {};
  const project = state.projects.find((p) => p.id === agent.projectId);
  const careful = state.settings.autonomy === 'edits';
  const flagged = stepsOf(tool, input, agent.cwd)
    .filter((s) => !project?.allowRules?.includes(ruleKey(s.tool, s.input)))
    .map((s) => ({ ...s, v: check(s.tool, s.input, agent.cwd, careful) }))
    .filter((s) => s.v.ask);
  if (!flagged.length) return {};

  // The answer is kept under the whole call (the whole patch), so it releases exactly what was shown.
  const key = `${turn}\n${actionKey(tool, input)}`;
  const entry = asked.get(key);
  if (!entry) {
    const e: { answer?: Answer; at: number } = { at: now };
    asked.set(key, e);
    const q = question(tool, input, flagged);
    void askUser(agent, q).then((a) => (e.answer = a));
    return deny(`${WAITING} (${q.reason})`);
  }
  if (!entry.answer) return deny(STILL_WAITING);
  asked.delete(key);
  const a = entry.answer;
  if (!a.allow) return deny(a.message ?? "The user didn't approve this step. Skip it and say so in your report.");
  if (!a.input) return {};
  // Approved as the user changed it: a changed command is what runs. A patch can't be changed (its
  // card doesn't offer it), and applying Codex's own version instead would ignore the user's edit.
  if (tool === 'Bash' && typeof a.input.command === 'string') return allowAs(a.input.command);
  return deny("The user changed this file edit before approving it, and Chief can't apply a changed patch. Don't make this edit; say so in your report.");
}

type Flagged = { tool: string; input: Record<string, unknown>; v: { summary: string; reason: string } };

/** The approval card for a call: a command as it is, or a patch with every file that needs the OK. */
function question(tool: string, input: any, flagged: Flagged[]) {
  if (tool !== 'apply_patch') return { tool: flagged[0].tool, summary: flagged[0].v.summary, reason: flagged[0].v.reason, input: flagged[0].input };
  const files = flagged.map((s) => String(s.input.file_path));
  const summary = files.length === 1 ? flagged[0].v.summary : `Edit ${files.length} files: ${files.map((f) => path.basename(f)).join(', ')}`;
  const reason = flagged.map((s) => (files.length === 1 ? s.v.reason : `${path.basename(String(s.input.file_path))}: ${s.v.reason}`)).join('; ');
  return { tool: 'apply_patch', summary, reason, input: { files, patch: String(input?.command ?? input?.patch ?? '') } };
}

/** Codex's hook posts each tool call here; an unknown or finished turn's link answers 404, which
 *  the hook command treats as "no". */
export function mountCodexGate(app: express.Express) {
  app.post('/hook/codex/:token', (req, res) => {
    const agent = agentForToken(req.params.token);
    if (!agent) return void res.status(404).json({});
    try {
      res.json(codexDecision(agent, req.params.token, req.body));
    } catch (e: any) {
      res.json(deny(`Chief couldn't check this step (${e?.message ?? e}), so it's blocked.`));
    }
  });
}
