import './setup.ts';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Access, Provider, ProviderHealth, RealProvider, Settings, Todo, UsageWindow } from '../shared/types.ts';
import { claudeWindow } from '../shared/usage.ts';
import { codexUsage } from './codexUsage.ts';
import { claudeConnectorArgs, codexLockdownArgs } from './connectors.ts';
import { secretDenyRules } from './policy.ts';
import { validModelId } from '../shared/models.ts';
import { runMockTurn } from './mock.ts';
import { MIN_CONTEXT, downloadedModels, hasLms, isLocalLmStudio, serverModels } from './lmstudio.ts';
import { runQuickTurn } from './quick.ts';
import { ACP, acpHealth, runAcpTurn, stopAllAcp } from './acp.ts';
import { ACP_IDS, isAcpId, type AcpId } from '../shared/acp.ts';
import { HOSTED, HOSTED_IDS, isHostedId, type HostedId, type HostedModel, type Usage } from '../shared/hosted.ts';

/** Provider-neutral stream of what an agent is doing. */
import { withoutAnthropicSignIn, workerEnv } from './workerEnv.ts';
import { listProcs, signalGroups, strayGroups, TurnProcs } from './procTree.ts';

export type Norm =
  | { kind: 'session'; sessionId: string }
  | { kind: 'model'; model: string }
  | { kind: 'delta'; text: string }
  | { kind: 'text'; text: string; parent?: string }
  | { kind: 'thinking'; text: string; parent?: string }
  | { kind: 'tool'; toolId: string; name: string; input: unknown; parent?: string }
  | { kind: 'tool_result'; toolId: string; output: string; isError: boolean; parent?: string }
  | { kind: 'todos'; todos: Todo[] }
  | { kind: 'result'; text: string; isError: boolean; costUsd?: number; tokensIn?: number; tokensOut?: number; usage?: Usage }
  /** Token counts of one answer from the model (repeated as it streams: the last one counts). */
  | { kind: 'usage'; id: string; usage: Usage }
  | { kind: 'error'; text: string }
  /** The subscription refused a request: its usage limit is used up. */
  | { kind: 'limit'; resetsAt?: number; type?: string }
  /** How much of the subscription's usage windows is used (shared/usage.ts). */
  | { kind: 'quota'; windows: UsageWindow[] };

export interface TurnOpts {
  provider: Provider;
  role: 'pm' | 'worker';
  prompt: string;
  systemPrompt: string;
  cwd: string;
  sessionId?: string;
  resume: boolean;
  model?: string;
  autonomy: Settings['autonomy'];
  /** URL of Chief's MCP endpoint; only the PM gets it. */
  mcpUrl?: string;
  /** Local workers: Chief's page-fetching tool, since they can't reach Claude Code's web tools. */
  webMcpUrl?: string;
  /** Local provider: base URL of the Anthropic-compatible server. */
  localBaseUrl?: string;
  /** A hosted provider: its address, and the shell command that prints its key (Claude Code runs it). */
  hosted?: { baseUrl: string; keyCommand: string };
  /** Connectors this run may read. Anything not listed is switched off. */
  access?: Access[];
  /** OpenCode agents: Chief's answer to each step it asks about (approvals.ts). None: no one is
   *  asked, so a step Chief's rules would ask about is refused. */
  permit?: (tool: string, input: Record<string, unknown>, id: string) => Promise<{ allow: boolean; message?: string }>;
  /** Workers: route permission requests to Chief's approval inbox. */
  gate?: { gateUrl: string; hookCommand: string; codexHookUrl?: string } | null;
  /** Chief's connector proxy (connectorHub.ts): the connector tools this agent may use, any provider. */
  connectorsUrl?: string | null;
  /** Chief's n8n tools, for a worker allowed to build or fix workflows. */
  n8nUrl?: string | null;
  /** Chief's browser proxy for this worker (browser.ts), when it was given the browser. */
  browserUrl?: string | null;
  /** How long Claude Code waits on Chief's approval tool before giving up. */
  approvalWaitMs?: number;
  /** A quick job: straight to the local model's chat API, no agent. */
  quick?: { json: boolean };
  /** Claude workers: Claude Code stops the turn once it has cost this much (Settings › Models). */
  maxBudgetUsd?: number;
  onEvent: (n: Norm) => void;
  /** Used by the mock provider to act as the PM without a model. */
  callTool?: (name: string, args: any) => Promise<string>;
}

export interface TurnHandle {
  stop: () => void;
  /** Resolves when the process is gone. `stderr` is the tail of what it printed there. */
  done: Promise<{ code: number | null; stderr: string }>;
}

const PM_BUILTINS = 'Read,Glob,Grep,WebSearch,WebFetch';
// Local models and hosted providers run Claude Code slimmed down (--bare), which offers only
// Bash, Edit and Read (Edit also creates files; there's no Glob, Grep or Write). Web search and fetch
// are served by Anthropic, so they're out too. Chief itself gets Read here, and searches files with
// its own find_files and search_files; workers search with Bash. The health check below makes sure
// Claude Code still offers these.
export const BARE_TOOLS = ['Bash', 'Edit', 'Read'];
const LOCAL_PM_BUILTINS = 'Read';
const LOCAL_WORKER_TOOLS = BARE_TOOLS.join(',');

/** Local models and the hosted providers run through the same Claude Code CLI, pointed at LM Studio
 *  or the provider instead of Anthropic. isHosted: another company's server, reached with a key. */
export const isHosted = (p: string): p is HostedId => isHostedId(p);
export function claudeArgs(o: TurnOpts): string[] {
  const local = o.provider === 'local';
  const hosted = isHosted(o.provider);
  // Not Anthropic: no Claude login, hooks, web tools or Claude-account connectors.
  const other = local || hosted;
  const gate = o.role === 'worker' ? o.gate : null;
  // With approvals on, anything that needs permission goes to Chief's approval tool instead of
  // being refused; Chief answers itself or waits for the user.
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-prompts', gate ? 'host' : 'none'];
  if (gate) {
    args.push('--permission-prompt-tool', 'mcp__gate__approve');
    // Local models and plans run with --bare, which skips hooks; their every permission request
    // reaches the approval tool anyway (they run in edit mode), and Chief's rules decide.
    if (!other)
      args.push(
        '--settings',
        JSON.stringify({
          hooks: {
            PreToolUse: [{ matcher: 'Bash|Write|Edit|MultiEdit|NotebookEdit|Read|Grep|NotebookRead|mcp__claude_ai_.*', hooks: [{ type: 'command', command: gate.hookCommand, timeout: 15 }] }],
            // After a step the user edited before approving, the agent is told what actually ran.
            PostToolUse: [{ matcher: 'Bash|Write|Edit|MultiEdit|NotebookEdit|mcp__claude_ai_.*', hooks: [{ type: 'command', command: gate.hookCommand, timeout: 15 }] }],
          },
        }),
      );
  }
  const gateServer = gate ? { gate: { type: 'http', url: gate.gateUrl } } : {};
  // Chief's connector proxy: it asks the user before changes itself, so its tools are pre-approved here.
  const conn = o.connectorsUrl ? { connectors: { type: 'http', url: o.connectorsUrl } } : {};
  args.push(o.resume ? '--resume' : '--session-id', o.sessionId!);
  // "--model=<id>": an id can never be read as an option of its own.
  if (o.model) {
    if (!validModelId(o.model)) throw new Error(`"${o.model}" isn't a valid model name.`);
    args.push(`--model=${o.model}`);
  }
  // Claude Code prices turns at Anthropic's rates, which mean nothing for another server.
  // Hosted agents: the streamed events carry each answer's token counts, for live pricing.
  if (hosted && o.role === 'worker') args.push('--include-partial-messages');
  if (!other && o.role === 'worker' && o.maxBudgetUsd && o.maxBudgetUsd > 0) args.push(`--max-budget-usd=${o.maxBudgetUsd}`);
  if (local) {
    // --bare skips the user's plugins, hooks and CLAUDE.md and never reads the subscription login.
    // Replacing Claude Code's long default prompt keeps the context small enough for local models.
    args.push('--bare', '--system-prompt', o.systemPrompt);
  } else if (hosted) {
    // --bare also means the Claude login is never read, so it can't be sent to another company's
    // server. The key comes from apiKeyHelper: Claude Code runs the command itself, so the key never
    // sits in the environment that the agent's own commands inherit. These models are big enough
    // for Claude Code's own instructions, so Chief's are added to them.
    if (!o.hosted) throw new Error(`${HOSTED[o.provider as HostedId].name} isn’t set up.`);
    args.push('--bare', '--settings', JSON.stringify({ apiKeyHelper: o.hosted.keyCommand }), '--append-system-prompt', o.systemPrompt);
  } else {
    args.push('--append-system-prompt', o.systemPrompt);
  }
  const pmTools = other ? LOCAL_PM_BUILTINS : PM_BUILTINS;
  // Connectors (Gmail, Slack, Notion… from the user's Claude account, plus their own MCP servers
  // and plugins) are off unless granted, and then limited to reading tools. Local models never
  // get them: they don't use the Claude login.
  if (other && o.role === 'worker') {
    args.push('--tools', LOCAL_WORKER_TOOLS);
    const own = { ...(o.webMcpUrl ? { web: { type: 'http', url: o.webMcpUrl } } : {}), ...(o.browserUrl ? { browser: { type: 'http', url: o.browserUrl } } : {}), ...gateServer, ...conn };
    args.push('--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: own }));
    const allowed = [...(o.webMcpUrl ? ['mcp__web__fetch_url', 'mcp__web__search_web'] : []), ...(o.browserUrl ? ['mcp__browser'] : []), ...(o.connectorsUrl ? ['mcp__connectors'] : [])];
    if (allowed.length) args.push('--allowedTools', allowed.join(','));
  }
  if (o.role === 'pm') {
    // The PM only delegates: it gets Chief's tools, read-only built-ins and whatever connectors
    // it was granted (read-only), and none of the user's plugins or hooks.
    // On a local or gateway model Chief has no web search of its own (Claude's is served by
    // Anthropic), so it gets the same read-only search and page reading its agents get.
    const web = other && o.webMcpUrl ? { web: { type: 'http', url: o.webMcpUrl } } : {};
    const own = { chief: { type: 'http', url: o.mcpUrl }, ...web, ...conn };
    const c = other
      ? { args: ['--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: own })], allowed: 'web' in web ? ['mcp__web__fetch_url', 'mcp__web__search_web'] : [], granted: [] }
      : claudeConnectorArgs(own, o.access ?? []);
    // Claude-account connectors only load with the user's own settings. When the PM has some, load
    // those settings but turn off hooks and skills; their plugins' tools are already disallowed.
    const settings = c.granted.length ? ['--setting-sources', 'user', '--settings', JSON.stringify({ disableAllHooks: true }), '--disable-slash-commands'] : ['--setting-sources', ''];
    args.push(
      '--include-partial-messages',
      ...settings,
      ...c.args,
      '--tools',
      pmTools,
      '--allowedTools',
      ['mcp__chief', ...(o.connectorsUrl ? ['mcp__connectors'] : []), pmTools, ...c.allowed].join(','),
    );
  } else if (!other) {
    const own = { ...gateServer, ...(o.n8nUrl ? { n8n: { type: 'http', url: o.n8nUrl } } : {}), ...(o.browserUrl ? { browser: { type: 'http', url: o.browserUrl } } : {}), ...conn };
    const c = claudeConnectorArgs(own, o.access ?? []);
    // Only the skills the user chose in Chief (listed in the instructions), not every skill and
    // plugin command on this Mac.
    args.push(...c.args, '--disable-slash-commands');
    const allowed = [...c.allowed, ...(o.n8nUrl ? ['mcp__n8n'] : []), ...(o.browserUrl ? ['mcp__browser'] : []), ...(o.connectorsUrl ? ['mcp__connectors'] : [])];
    if (allowed.length) args.push('--allowedTools', allowed.join(','));
  }
  if (o.role === 'pm') {
    /* permissions: --allowedTools above */
  } else if (o.autonomy === 'full') {
    args.push('--dangerously-skip-permissions');
  } else {
    // Auto mode's safety judge is built for Claude; on other models, with approvals on, Chief's rules judge instead.
    args.push('--permission-mode', o.autonomy === 'auto' && !(other && gate) ? 'auto' : 'acceptEdits');
  }
  // Key, password and token files: workers with the approval hook ask first (policy.ts); anyone
  // without it (local models and plans skip hooks, Chief itself, approvals off) can't read them at all.
  if (other || !gate) {
    const i = args.indexOf('--disallowedTools');
    const rules = secretDenyRules();
    if (i >= 0) args[i + 1] = [args[i + 1], ...rules].filter(Boolean).join(',');
    else args.push('--disallowedTools', rules.join(','));
  }
  return args;
}

export function codexArgs(o: TurnOpts): string[] {
  const args = ['exec', '--json', '--skip-git-repo-check', '-C', o.cwd];
  if (o.model) {
    if (!validModelId(o.model)) throw new Error(`"${o.model}" isn't a valid model name.`);
    args.push(`--model=${o.model}`);
  }
  // The user's Codex MCP servers, ChatGPT apps, browser and computer control are off for Chief's runs.
  args.push(...codexLockdownArgs());
  if (o.role === 'pm') {
    // Chief's own tools need no approval: in `codex exec` nobody could give it, and every call would be refused.
    args.push('--sandbox', 'read-only', '-c', `mcp_servers.chief.url="${o.mcpUrl}"`, '-c', 'mcp_servers.chief.default_tools_approval_mode="approve"', '-c', 'mcp_servers.chief.tool_timeout_sec=240');
  } else if (o.autonomy === 'full') {
    args.push('--dangerously-bypass-approvals-and-sandbox');
  } else if (o.autonomy === 'auto' || (o.gate?.codexHookUrl && o.role === 'worker')) {
    // Balanced, or Careful with approvals on: Codex works inside its workspace, and Chief's rules
    // check each command and file edit first through Codex's hook (codexGate.ts). The sandbox
    // stays as a second line: OpenAI calls hooks a guardrail, not a complete boundary.
    args.push('--sandbox', 'workspace-write');
  } else {
    // Careful with approvals off: nothing can check Codex's commands, so it may only read (in a
    // writable sandbox `rm -rf src` or `git reset --hard` would run unasked).
    args.push('--sandbox', 'read-only');
  }
  if (o.role === 'worker' && o.autonomy !== 'full' && o.gate?.codexHookUrl) {
    // The hook is Chief's own, made for this run, so Codex's trust review (for hooks found in
    // config files) doesn't apply. It answers fast; a timeout would let the step run, so it's long.
    args.push('--dangerously-bypass-hook-trust', '-c', `hooks.PreToolUse=[{matcher=".*", hooks=[{type="command", command=${JSON.stringify(codexHookCommand(o.gate.codexHookUrl))}, timeout=120}]}]`);
  }
  // Connectors reach Codex only through Chief's proxy (its own apps stay off): Chief asks the user
  // before each change, so Codex runs the tools without asking, and waits as long as an approval can.
  if (o.connectorsUrl) {
    const wait = Math.max(240, Math.ceil((o.approvalWaitMs ?? 0) / 1000));
    args.push('-c', `mcp_servers.connectors.url="${o.connectorsUrl}"`, '-c', 'mcp_servers.connectors.default_tools_approval_mode="approve"', '-c', `mcp_servers.connectors.tool_timeout_sec=${wait}`);
  }
  // Codex has no system-prompt flag, so the brief rides along on the first message.
  const prompt = o.resume ? o.prompt : `${o.systemPrompt}\n\n---\n\n${o.prompt}`;
  if (o.resume && o.sessionId) args.push('resume', o.sessionId);
  args.push(prompt);
  return args;
}

const asText = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b: any) => (b?.type === 'text' ? b.text : b?.type ? `[${b.type}]` : '')).join('\n');
  return content == null ? '' : JSON.stringify(content);
};

const clip = (s: string, n = 6000) => (s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters)` : s);

const usageOf = (u: any): Usage => ({
  input: Number(u?.input_tokens) || 0,
  output: Number(u?.output_tokens) || 0,
  cacheRead: Number(u?.cache_read_input_tokens) || 0,
  cacheWrite: Number(u?.cache_creation_input_tokens) || 0,
});

/** What parseClaude remembers between lines: the agent's to-do list, and each answer being streamed
 *  (by subagent), so its token counts can be reported as they grow. */
export type ClaudeState = { todos: Todo[]; answers?: Record<string, { id: string; start: any }> };

export function parseClaude(j: any, emit: (n: Norm) => void, st: ClaudeState) {
  const parent: string | undefined = j.parent_tool_use_id || undefined;
  switch (j.type) {
    case 'system':
      if (j.subtype === 'init' && typeof j.model === 'string' && j.model) emit({ kind: 'model', model: j.model });
      break;
    case 'rate_limit_event': {
      const i = j.rate_limit_info ?? {};
      if (i.status === 'rejected') emit({ kind: 'limit', resetsAt: typeof i.resetsAt === 'number' ? i.resetsAt * 1000 : undefined, type: i.rateLimitType });
      const w = claudeWindow(i);
      if (w) emit({ kind: 'quota', windows: [w] });
      break;
    }
    case 'stream_event': {
      const e = j.event;
      const d = e?.delta;
      if (!parent && e?.type === 'content_block_delta' && d?.type === 'text_delta') emit({ kind: 'delta', text: d.text });
      // An answer's real output count only arrives at its end (message_delta); the assistant line
      // before it says 1. Report both, so a long answer is priced while it's still running.
      const key = parent ?? '';
      if (e?.type === 'message_start' && typeof e.message?.id === 'string') {
        st.answers = { ...st.answers, [key]: { id: e.message.id, start: e.message.usage ?? {} } };
        emit({ kind: 'usage', id: e.message.id, usage: usageOf(e.message.usage) });
      } else if (e?.type === 'message_delta' && e.usage && st.answers?.[key]) {
        const a = st.answers[key];
        emit({ kind: 'usage', id: a.id, usage: usageOf({ ...a.start, ...e.usage }) });
      }
      break;
    }
    case 'assistant':
      // Claude Code's own error lines ("You've hit your limit…") come as assistant messages from a
      // "<synthetic>" model. They aren't the agent talking.
      if (j.message?.model === '<synthetic>') {
        const t = (j.message?.content ?? [])
          .map((b: any) => b?.text ?? '')
          .join(' ')
          .trim();
        if (t) emit({ kind: 'error', text: t });
        break;
      }
      if (typeof j.message?.id === 'string' && j.message.usage) emit({ kind: 'usage', id: j.message.id, usage: usageOf(j.message.usage) });
      for (const b of j.message?.content ?? []) {
        if (b.type === 'text' && b.text?.trim()) emit({ kind: 'text', text: b.text, parent });
        else if (b.type === 'thinking' && b.thinking?.trim()) emit({ kind: 'thinking', text: b.thinking, parent });
        else if (b.type === 'tool_use') {
          emit({ kind: 'tool', toolId: b.id, name: b.name, input: b.input, parent });
          if (!parent) trackTodos(b.name, b.input, st, emit);
        }
      }
      break;
    case 'user':
      for (const b of Array.isArray(j.message?.content) ? j.message.content : []) {
        if (b.type === 'tool_result') emit({ kind: 'tool_result', toolId: b.tool_use_id, output: clip(asText(b.content)), isError: !!b.is_error, parent });
      }
      break;
    case 'result': {
      const u = j.usage ?? {};
      emit({
        kind: 'result',
        text: typeof j.result === 'string' ? j.result : '',
        isError: !!j.is_error,
        costUsd: j.total_cost_usd,
        tokensIn: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
        tokensOut: u.output_tokens ?? 0,
        usage: j.usage ? usageOf(u) : undefined,
      });
      break;
    }
  }
}

/** Claude Code keeps its plan with TodoWrite (older) or TaskCreate/TaskUpdate (newer). */
function trackTodos(name: string, input: any, st: { todos: Todo[] }, emit: (n: Norm) => void) {
  if (name === 'TodoWrite' && Array.isArray(input?.todos)) {
    st.todos = input.todos.map((t: any) => ({ text: String(t.content ?? t.subject ?? ''), status: t.status ?? 'pending' }));
  } else if (name === 'TaskCreate' && input?.subject) {
    st.todos = [...st.todos, { text: String(input.subject), status: 'pending' }];
  } else if (name === 'TaskUpdate' && input?.taskId != null) {
    const idx = Number(input.taskId) - 1;
    if (!st.todos[idx]) return;
    st.todos = st.todos.map((t, i) => (i !== idx ? t : { text: input.subject ?? t.text, status: input.status === 'deleted' ? 'completed' : (input.status ?? t.status) }));
  } else return;
  emit({ kind: 'todos', todos: st.todos });
}

function parseCodex(j: any, emit: (n: Norm) => void, st: { last: string; tokensIn: number; tokensOut: number; thread?: string }) {
  switch (j.type) {
    case 'thread.started':
      if (j.thread_id) emit({ kind: 'session', sessionId: j.thread_id });
      if (j.thread_id) st.thread = String(j.thread_id);
      break;
    case 'item.started':
    case 'item.completed': {
      const it = j.item ?? {};
      const done = j.type === 'item.completed';
      if (it.type === 'agent_message' && done) {
        st.last = it.text ?? '';
        if (st.last.trim()) emit({ kind: 'text', text: st.last });
      } else if (it.type === 'reasoning' && done) {
        if (it.text?.trim()) emit({ kind: 'thinking', text: it.text });
      } else if (it.type === 'command_execution') {
        if (!done) emit({ kind: 'tool', toolId: it.id, name: 'Bash', input: { command: it.command } });
        else emit({ kind: 'tool_result', toolId: it.id, output: clip(it.aggregated_output ?? ''), isError: (it.exit_code ?? 0) !== 0 });
      } else if (it.type === 'file_change' && done) {
        emit({ kind: 'tool', toolId: it.id, name: 'file_change', input: { changes: it.changes } });
        emit({ kind: 'tool_result', toolId: it.id, output: it.status ?? 'applied', isError: it.status === 'failed' });
      } else if (it.type === 'mcp_tool_call') {
        if (!done) emit({ kind: 'tool', toolId: it.id, name: `mcp__${it.server}__${it.tool}`, input: it.arguments ?? {} });
        else emit({ kind: 'tool_result', toolId: it.id, output: clip(asText(it.result?.content ?? it.error?.message ?? '')), isError: it.status === 'failed' });
      } else if (it.type === 'web_search' && done) {
        emit({ kind: 'tool', toolId: it.id, name: 'WebSearch', input: { query: it.query } });
      } else if (it.type === 'todo_list' && Array.isArray(it.items)) {
        emit({ kind: 'todos', todos: it.items.map((x: any) => ({ text: String(x.text ?? ''), status: x.completed ? 'completed' : 'pending' })) });
      } else if (it.type === 'error' && done) {
        emit({ kind: 'error', text: it.message ?? 'error' });
      }
      break;
    }
    case 'turn.completed':
      st.tokensIn += (j.usage?.input_tokens ?? 0) + (j.usage?.cached_input_tokens ?? 0);
      st.tokensOut += j.usage?.output_tokens ?? 0;
      emit({ kind: 'result', text: st.last, isError: false, tokensIn: st.tokensIn, tokensOut: st.tokensOut });
      break;
    case 'turn.failed':
      emit({ kind: 'result', text: j.error?.message ?? 'Turn failed', isError: true });
      break;
    case 'error':
      emit({ kind: 'error', text: j.message ?? 'error' });
      break;
  }
}

/** For Chief's own short calls to the Claude and Codex CLIs (health checks, one-shot questions): the
 *  allowlisted environment (workerEnv.ts) with both CLIs' sign-ins. Agents get only their own. Being
 *  an allowlist, it also leaves out a Claude Code session's host settings if Chief was started from
 *  one, which would override the user's own login. */
export const childEnv: NodeJS.ProcessEnv = workerEnv(['claude', 'codex']);

export function localEnv(o: Pick<TurnOpts, 'model' | 'localBaseUrl'>): NodeJS.ProcessEnv {
  const m = o.model ?? '';
  return {
    // No provider sign-in, not even a granted one: an Anthropic token here would be sent to the local
    // model's address.
    ...withoutAnthropicSignIn(workerEnv([])),
    ANTHROPIC_BASE_URL: o.localBaseUrl,
    // LM Studio ignores the key, but Claude Code needs one to skip the account login.
    ANTHROPIC_API_KEY: 'lm-studio',
    // Claude Code makes some background calls with its "small" model; keep those local too.
    ANTHROPIC_DEFAULT_HAIKU_MODEL: m,
    ANTHROPIC_DEFAULT_SONNET_MODEL: m,
    ANTHROPIC_DEFAULT_OPUS_MODEL: m,
    ANTHROPIC_SMALL_FAST_MODEL: m,
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8192',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
  };
}

/** A hosted provider: Claude Code talks to its server, with the key from apiKeyHelper.
 *  Any Anthropic key or token in Chief's own environment is removed, or Claude Code would send that
 *  instead (and to the wrong company). */
export function hostedEnv(o: { model?: string; hosted?: TurnOpts['hosted'] }): NodeJS.ProcessEnv {
  if (!o.hosted) throw new Error('No key is set up for this provider.');
  const env: NodeJS.ProcessEnv = { ...withoutAnthropicSignIn(workerEnv([])), ANTHROPIC_BASE_URL: o.hosted.baseUrl, DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' };
  // Claude Code's background calls use its "small" model: keep those on the same model (and account).
  if (o.model) for (const k of ['ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL']) env[k] = o.model;
  return env;
}

/** A hosted provider is ready when its key is saved and Claude Code, which runs it, works. */
export function hostedHealth(id: HostedId, hasKey: boolean, models: HostedModel[], claudeInstalled: boolean, claudeOld: string): ProviderHealth {
  const name = HOSTED[id].name;
  return {
    installed: claudeInstalled,
    loggedIn: hasKey && claudeInstalled && !claudeOld,
    version: models.length ? `${models.length} models` : '',
    detail: !claudeInstalled
      ? `Needs the Claude Code program installed (no Claude account): Chief runs ${name} models with it`
      : claudeOld
        ? `Chief runs ${name} models with the Claude Code program: ${claudeOld}`
        : hasKey
          ? 'Key saved'
          : 'Not set up',
    models: models.map((m) => m.id),
    catalog: models,
  };
}

const live = new Set<ChildProcess>();

/** How long a stopped agent gets to finish up before it, and anything it started, is killed. */
const graceMs = () => Number(process.env.CHIEF_KILL_GRACE_MS) || 4000;
/** After the CLI exits, how long its output may stay open (a program it left running holds it). */
const closeWaitMs = () => Number(process.env.CHIEF_CLOSE_WAIT_MS) || 3000;

/** The agent's process groups (procTree.ts): its own, which stays reachable after the CLI exits,
 *  plus, while the CLI still runs, those of background commands it moved to groups of their own. */
const groupsFor = (child: ChildProcess) => {
  const t = turns.get(child);
  if (child.pid == null || !t) return [];
  const procs = listProcs();
  const now = Date.now();
  // Everything recorded during the turn (and what it started since), wherever it went.
  t.procs.record(procs, now);
  const groups = t.procs.groups(procs, now);
  // …and what its `cmd &` commands left without a parent too fast to be recorded, in its folder,
  // during this turn, unless it was seen with a parent of its own. If another agent is working in the
  // same folder, only what started before its turn began.
  const others = [...live].filter((c) => c !== child && turns.get(c)?.cwd === t.cwd).map((c) => turns.get(c)!.since);
  const strays = strayGroups(t.cwd, t.since, procs, undefined, now, Math.min(Infinity, ...others), (p) => t.procs.notOurs(p, now));
  return [...new Set([...groups, ...strays])];
};
/** Each running agent's folder, when its turn started, and the processes recorded during it. */
const turns = new WeakMap<ChildProcess, { cwd: string; since: number; procs: TurnProcs }>();
/** How often a turn's processes are recorded. */
const pollMs = () => Number(process.env.CHIEF_PROC_POLL_MS) || 1000;

/** Stop: ask nicely, then kill whatever is still there after the grace period. The groups are read
 *  once, before anything is signalled, while the tree still links them to the agent. */
function killTree(child: ChildProcess) {
  const groups = groupsFor(child);
  signalGroups(groups, 'SIGTERM');
  setTimeout(() => signalGroups(groups, 'SIGKILL'), graceMs()).unref();
}

/** Groups asked to stop when Chief began quitting, so they can still be killed once their CLIs have
 *  exited and left the list. */
let quitting: number[] = [];
export function killAll() {
  for (const c of live) {
    const groups = groupsFor(c);
    quitting.push(...groups);
    signalGroups(groups, 'SIGTERM');
  }
  stopAllAcp();
}

/** Chief is quitting: anything that ignored SIGTERM is killed now. */
export function killAllNow() {
  for (const c of live) quitting.push(...groupsFor(c));
  signalGroups([...new Set(quitting)], 'SIGKILL');
  quitting = [];
  stopAllAcp('SIGKILL');
}

/** The top-level `model = "…"` in Codex's config.toml (before any [section]), if set. */
function codexDefaultModel(): string {
  try {
    const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    const toml = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
    const top = toml.split(/^\s*\[/m)[0];
    return /^\s*model\s*=\s*["']([^"']+)["']/m.exec(top)?.[1] ?? '';
  } catch {
    return '';
  }
}

/** What Codex runs as its hook (codexGate.ts): hand the call to Chief; if Chief can't be reached or
 *  the turn's link no longer works, refuse. */
export function codexHookCommand(url: string): string {
  const no = JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'Chief could not be reached to check this step, so it is blocked. Try again in a minute.',
    },
  });
  return `curl -sf --max-time 20 -X POST -H 'Content-Type: application/json' --data-binary @- '${url}' || printf '%s\\n' '${no}'`;
}

/** An agent's connector, approval, n8n and browser URLs carry its turn's secret: never in a log. */
export const redactUrls = (s: string) => s.replace(/\/(mcp\/(?:connectors|gate|n8n|browser)|hook(?:\/codex)?)\/[0-9a-f]{8,}/g, '/$1/…');
/** One line of an agent's output for Chief's debug log (CHIEF_DEBUG=1), with turn secrets hidden
 *  before it's cut short, so a cut can't leave part of one showing. */
export const debugLine = (role: string, line: string) => `[chief] ${role} ← ${redactUrls(line).slice(0, 1500)}`;

export function runTurn(o: TurnOpts): TurnHandle {
  if (o.provider === 'mock') return runMockTurn(o);
  if (o.quick) return runQuickTurn({ ...o, json: o.quick.json });
  if (isAcpId(o.provider)) return runAcpTurn(ACP[o.provider], o);

  const viaClaude = o.provider === 'claude' || o.provider === 'local' || isHosted(o.provider);
  const bin = viaClaude ? 'claude' : 'codex';
  const args = viaClaude ? claudeArgs(o) : codexArgs(o);
  const baseEnv = o.provider === 'local' ? localEnv(o) : isHosted(o.provider) ? hostedEnv(o) : workerEnv([viaClaude ? 'claude' : 'codex']);
  // Claude Code gives up on a tool call after about a minute. Approvals wait longer, and so does
  // the PM's run_quick, which returns the quick job's answer when it's done.
  const toolWait = o.gate && o.approvalWaitMs ? o.approvalWaitMs : o.role === 'pm' ? 240_000 : 0;
  // Claude Code 2.1.3xx also aborts a tool call that's silent for 5 minutes, which is exactly what a
  // tool waiting for the user's OK is: raise that limit to the same wait.
  const env = toolWait ? { ...baseEnv, MCP_TOOL_TIMEOUT: String(toolWait), CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: String(toolWait) } : baseEnv;
  const child = spawn(bin, args, { cwd: o.cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'], env });
  const since = Date.now();
  const procs = new TurnProcs(child.pid ?? 0, since);
  turns.set(child, { cwd: o.cwd, since, procs });
  const poll = child.pid == null ? undefined : setInterval(() => procs.record(), pollMs());
  poll?.unref();
  live.add(child);
  const debug = process.env.CHIEF_DEBUG === '1';
  if (debug) console.error(`[chief] ${bin} ${args.map((a) => redactUrls(a.length > 80 ? a.slice(0, 80) + '…' : a)).join(' ')}`);

  if (viaClaude) child.stdin!.end(o.prompt);
  else child.stdin!.end();
  // Codex's JSON output never names its model, so report the one it was given or its configured default.
  if (!viaClaude) {
    const m = o.model || codexDefaultModel();
    if (m) setImmediate(() => o.onEvent({ kind: 'model', model: m }));
  }

  const claudeState: ClaudeState = { todos: [] };
  const codexState: { last: string; tokensIn: number; tokensOut: number; thread?: string } = { last: '', tokensIn: 0, tokensOut: 0, thread: o.sessionId };
  readline.createInterface({ input: child.stdout! }).on('line', (line) => {
    if (debug && !line.includes('"stream_event"')) console.error(debugLine(o.role, line));
    if (!line.trim().startsWith('{')) return;
    let j: any;
    try {
      j = JSON.parse(line);
    } catch {
      return;
    }
    try {
      if (viaClaude) parseClaude(j, o.onEvent, claudeState);
      else parseCodex(j, o.onEvent, codexState);
    } catch (e) {
      console.error('[chief] failed to handle agent output', e);
    }
  });

  let stderr = '';
  child.stderr!.on('data', (c) => {
    stderr = (stderr + c).slice(-4000);
  });

  const done = new Promise<{ code: number | null; stderr: string }>((resolve) => {
    child.on('error', (e: NodeJS.ErrnoException) => {
      clearInterval(poll);
      live.delete(child);
      resolve({ code: -1, stderr: e.code === 'ENOENT' ? `The \`${bin}\` command is not installed or not on PATH.` : String(e.message) });
    });
    let settled = false;
    // The turn is over: whatever the agent started and left running (in its process group, or
    // orphaned in its folder by a `cmd &`) is stopped too. Nothing an agent starts outlives its turn.
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      killTree(child);
      // Codex wrote how much of the plan is used to its session file; Claude said so as it went.
      if (!viaClaude && o.provider === 'codex') {
        const w = codexUsage(codexState.thread);
        if (w.length) o.onEvent({ kind: 'quota', windows: w });
      }
      clearInterval(poll);
      live.delete(child);
      resolve({ code, stderr: stderr.trim() });
    };
    child.on('close', (code) => finish(code));
    // A program the agent left running can hold its output open, so 'close' may never come: the
    // turn ends a little after the CLI exits anyway.
    child.on('exit', (code) => {
      procs.rootExited = true;
      setTimeout(() => finish(code), closeWaitMs()).unref();
    });
  });

  return { stop: () => killTree(child), done };
}

function sh(cmd: string, args: string[]): Promise<{ ok: boolean; out: string; missing: boolean }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 15000, env: childEnv }, (err: any, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || stderr || '').trim(), missing: err?.code === 'ENOENT' });
    });
  });
}

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** LM Studio's own API says which models are chat models and which are loaded; fall back to the
 *  OpenAI-style list for other servers. */
export async function localHealth(base: string): Promise<ProviderHealth> {
  const root = base.replace(/\/+$/, '').replace(/\/v1$/, '');
  const where = `LM Studio at ${root.replace(/^https?:\/\//, '')}`;
  const lm = await serverModels(base);
  if (lm) {
    const models = [...lm.filter((m) => m.loaded), ...lm.filter((m) => !m.loaded)].map((m) => m.id);
    const loaded = lm.filter((m) => m.loaded).map((m) => m.id);
    const small = lm.find((m) => m.loaded && m.context < Math.min(MIN_CONTEXT, m.max));
    return {
      installed: true,
      loggedIn: models.length > 0,
      version: where,
      models,
      loaded,
      detail: !models.length
        ? 'Server is running but has no chat models — download one in LM Studio'
        : small && isLocalLmStudio(base)
          ? `${small.id} is loaded with a ${Math.round(small.context / 1024)}k context; Chief reloads it at 32k when a local agent starts`
          : `${models.length} model${models.length > 1 ? 's' : ''} available`,
    };
  }
  // Not LM Studio's API: some other OpenAI-style local server.
  try {
    const j = await getJson(`${root}/v1/models`);
    const models = (j.data ?? []).map((m: any) => m.id).filter((id: string) => !/embed/i.test(id));
    return { installed: true, loggedIn: models.length > 0, version: where, models, detail: models.length ? `${models.length} models available` : 'No models on the server' };
  } catch {
    /* nothing answering */
  }
  // Server off, but LM Studio is on this Mac: Chief can start it when a local agent needs it.
  if (isLocalLmStudio(base)) {
    const models = await downloadedModels();
    if (models.length) return { installed: true, loggedIn: true, version: 'LM Studio (server off)', models, loaded: [], detail: 'Server is off; Chief starts it when a local agent needs it' };
  }
  // LM Studio is on this Mac but has no models yet.
  if (isLocalLmStudio(base) && hasLms()) return { installed: true, loggedIn: false, version: 'LM Studio', models: [], detail: 'LM Studio has no models yet — open it and download one' };
  return {
    installed: false,
    loggedIn: false,
    version: '',
    models: [],
    detail: `No local server at ${root} — in LM Studio open Developer and start the server, or run \`lms server start\``,
  };
}

/** Codex's own model list (`codex debug models`), minus the ones it hides. */
export function parseCodexModels(out: string): { id: string; label: string; note?: string }[] {
  try {
    const j = JSON.parse(out);
    const list: any[] = Array.isArray(j) ? j : Array.isArray(j?.models) ? j.models : [];
    return list
      .filter((m) => typeof m?.slug === 'string' && m.slug && m.visibility !== 'hide')
      .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
      .map((m) => ({ id: m.slug, label: String(m.display_name || m.slug), ...(m.description ? { note: String(m.description) } : {}) }));
  } catch {
    return [];
  }
}

let codexList: { at: number; list: { id: string; label: string; note?: string }[] } | null = null;
const CODEX_LIST_MS = 30 * 60_000;
async function codexModels(force: boolean) {
  if (!force && codexList && Date.now() - codexList.at < CODEX_LIST_MS) return codexList.list;
  const r = await sh('codex', ['debug', 'models']);
  const list = r.ok ? parseCodexModels(r.out) : [];
  // Keep the last good list if Codex didn't answer this time.
  if (list.length || !codexList) codexList = { at: Date.now(), list };
  return codexList.list;
}

/** The test request for a hosted provider's model. With `key`, a key that isn't saved yet: Claude
 *  Code reads it from this process's environment (no tools run in a test, so nothing else can). */
export function hostedTestCommand(id: string, hosted: { baseUrl: string; keyCommand?: string }, key?: string): { args: string[]; env: NodeJS.ProcessEnv } {
  const keyCommand = key ? 'printf %s "$CHIEF_TEST_KEY"' : hosted.keyCommand;
  if (!keyCommand) throw new Error('No key to test with.');
  const env = hostedEnv({ model: id, hosted: { baseUrl: hosted.baseUrl, keyCommand } });
  if (key) env.CHIEF_TEST_KEY = key;
  const args = [
    '-p',
    'Reply with just: OK',
    `--model=${id}`,
    '--max-turns',
    '1',
    '--bare',
    '--settings',
    JSON.stringify({ apiKeyHelper: keyCommand }),
    '--strict-mcp-config',
    '--setting-sources',
    '',
    '--tools',
    '',
  ];
  return { args, env };
}

/** One tiny request to check that a model id works. Uses a little of the subscription. */
export function testModel(p: 'claude' | 'codex' | HostedId, id: string, hosted?: { baseUrl: string; keyCommand?: string; key?: string }): Promise<{ ok: boolean; message: string }> {
  const prompt = 'Reply with just: OK';
  let env = childEnv;
  let cmd: string;
  let args: string[];
  if (isHostedId(p)) {
    if (!hosted) return Promise.resolve({ ok: false, message: `${HOSTED[p].name} isn’t set up.` });
    cmd = 'claude';
    ({ args, env } = hostedTestCommand(id, hosted, hosted.key));
  } else if (p === 'claude') {
    cmd = 'claude';
    args = ['-p', prompt, `--model=${id}`, '--max-turns', '1', '--strict-mcp-config', '--setting-sources', '', '--tools', ''];
  } else {
    cmd = 'codex';
    args = ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '-C', os.tmpdir(), `--model=${id}`, ...codexLockdownArgs(), prompt];
  }
  return new Promise((resolve) => {
    // stdin closed, or the CLI waits for it.
    const child = spawn(cmd, args, { env, cwd: os.tmpdir(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let errText = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (errText += d));
    const timer = setTimeout(() => child.kill('SIGTERM'), 90_000);
    // Plain lines, without colour codes or the CLI's warnings.
    const lines = (t: string) =>
      t
        .replace(/\x1b\[[0-9;]*m/g, '')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !/^warning:/i.test(l));
    const cut = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
    child.on('error', (e: any) => {
      clearTimeout(timer);
      resolve({ ok: false, message: e?.code === 'ENOENT' ? `${cmd} isn’t installed.` : String(e?.message ?? e) });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const said = lines(out);
      if (code === 0) return resolve({ ok: true, message: cut(said.at(-1) ?? 'Answered.', 120) });
      const all = [...new Set([...said, ...lines(errText)])];
      const why = all.filter((l) => /error|not|invalid|unsupported|support|denied|limit/i.test(l));
      resolve({ ok: false, message: signal ? 'It took more than 90 seconds.' : cut((why.length ? why : all).slice(-2).join(' ') || 'It didn’t answer.', 300) });
    });
  });
}

/** Options Chief passes to each CLI. An older CLI that doesn't know one fails every turn with
 *  "unknown option", so the health check looks for them in its --help. */
export const CLAUDE_FLAGS = ['--permission-prompts', '--setting-sources', '--strict-mcp-config', '--include-partial-messages', '--disable-slash-commands', '--tools'];
export const CODEX_FLAGS = ['--json', '--skip-git-repo-check', '--sandbox', '--disable'];
export const missingFlags = (help: string, flags: string[]) => flags.filter((f) => !new RegExp(`(^|[\\s,])${f.replace(/-/g, '\\-')}(?![\\w-])`).test(help));
/** The CLI's --help, read once per version. */
const helpCache = new Map<string, string>();
async function helpFor(cmd: string, args: string[], version: string) {
  const key = `${cmd} ${version}`;
  if (!helpCache.has(key)) {
    const r = await sh(cmd, args);
    if (!r.ok && !r.out) return '';
    helpCache.set(key, r.out);
  }
  return helpCache.get(key)!;
}
/** Tools Claude Code offers in --bare mode, read once per version from its first line of output.
 *  That line comes before any request; the run then stops, with no key and an address on this Mac
 *  that nothing answers, so nothing leaves it. */
const bareCache = new Map<string, string[] | null>();
async function bareTools(version: string): Promise<string[] | null> {
  if (bareCache.has(version)) return bareCache.get(version)!;
  const env: NodeJS.ProcessEnv = { ...childEnv, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  const tools = await new Promise<string[] | null>((resolve) => {
    const c = spawn(
      'claude',
      ['-p', 'hi', '--bare', '--tools', BARE_TOOLS.join(','), '--output-format', 'stream-json', '--verbose', '--max-turns', '1', '--strict-mcp-config', '--setting-sources', ''],
      {
        cwd: os.tmpdir(),
        env,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    const timer = setTimeout(() => c.kill('SIGTERM'), 20_000);
    let done = false;
    readline.createInterface({ input: c.stdout! }).on('line', (line) => {
      if (done) return;
      try {
        const j = JSON.parse(line);
        if (j.type === 'system' && Array.isArray(j.tools)) {
          done = true;
          resolve(j.tools.map(String));
          c.kill('SIGTERM');
        }
      } catch {
        /* not JSON */
      }
    });
    c.on('error', () => resolve(null));
    c.on('close', () => {
      clearTimeout(timer);
      if (!done) resolve(null);
    });
  });
  bareCache.set(version, tools);
  return tools;
}

/** What local and hosted agents would be missing (null: couldn't tell, so don't complain). */
export const missingBareTools = (offered: string[] | null) => (offered ? BARE_TOOLS.filter((t) => !offered.includes(t)) : []);

const tooOld = (name: string, version: string, missing: string[], fix: string) =>
  `${name} ${version.replace(/\s*\(.*\)$/, '')} is too old for Chief (it doesn’t know ${missing.slice(0, 2).join(' and ')}). Update it: ${fix}`;

export async function checkHealth(
  localBaseUrl: string,
  refreshModels = false,
  hosted: Partial<Record<HostedId, { hasKey: boolean; models: HostedModel[] }>> = {},
): Promise<Record<RealProvider, ProviderHealth>> {
  const [cv, ca, xv, xa, local, codexCatalog, acp] = await Promise.all([
    sh('claude', ['--version']),
    sh('claude', ['auth', 'status']),
    sh('codex', ['--version']),
    sh('codex', ['login', 'status']),
    localHealth(localBaseUrl),
    codexModels(refreshModels),
    Promise.all(ACP_IDS.map((id) => acpHealth(ACP[id], refreshModels))),
  ]);

  let claudeIn = false;
  try {
    claudeIn = !!JSON.parse(ca.out).loggedIn;
  } catch {
    claudeIn = ca.ok && /logged in/i.test(ca.out) && !/not logged in/i.test(ca.out);
  }
  const codexIn = xa.ok && !/not logged in/i.test(xa.out);
  const claudeVersion = cv.ok ? cv.out.split('\n')[0] : '';
  const codexVersion = xv.ok ? xv.out.split('\n')[0] : '';
  // A CLI too old for the options Chief uses would fail every turn: count it as not ready.
  const [claudeHelp, codexHelp] = await Promise.all([claudeVersion ? helpFor('claude', ['--help'], claudeVersion) : '', codexVersion ? helpFor('codex', ['exec', '--help'], codexVersion) : '']);
  const claudeMissing = claudeHelp ? missingFlags(claudeHelp, CLAUDE_FLAGS) : [];
  const codexMissing = codexHelp ? missingFlags(codexHelp, CODEX_FLAGS) : [];
  const claudeOld = claudeMissing.length ? tooOld('Claude Code', claudeVersion, claudeMissing, '`claude update`') : '';
  // Agents on other models need Claude Code's slim mode to keep offering these tools.
  const bareMissing = claudeVersion && !claudeOld ? missingBareTools(await bareTools(claudeVersion)) : [];
  const slimBroken = bareMissing.length
    ? `Claude Code ${claudeVersion.replace(/\s*\(.*\)$/, '')} no longer offers ${bareMissing.join(' and ')} to models other than Claude, which their agents need. Update Chief, or tell its developer.`
    : '';
  if (slimBroken) console.log(`[chief] ${slimBroken}`);
  const codexOld = codexMissing.length ? tooOld('Codex', codexVersion, codexMissing, '`codex update`') : '';
  if (claudeOld) console.log(`[chief] ${claudeOld}`);
  if (codexOld) console.log(`[chief] ${codexOld}`);

  return {
    claude: {
      installed: !cv.missing,
      loggedIn: claudeIn && !claudeOld,
      version: claudeVersion,
      outdated: claudeOld || undefined,
      detail: cv.missing ? 'Claude Code CLI not found' : claudeOld || (claudeIn ? 'Signed in' : 'Not signed in — run `claude auth login`'),
    },
    codex: {
      installed: !xv.missing,
      loggedIn: codexIn && !codexOld,
      version: codexVersion,
      outdated: codexOld || undefined,
      detail: xv.missing ? 'Not installed — `npm i -g @openai/codex`' : codexOld || (codexIn ? 'Signed in' : 'Not signed in — run `codex login`'),
      models: codexCatalog.map((m) => m.id),
      catalog: codexCatalog,
    },
    local: {
      ...local,
      installed: local.installed && !cv.missing,
      // Local models run through Claude Code too.
      loggedIn: local.loggedIn && !claudeOld && !slimBroken,
      outdated: claudeOld || slimBroken || undefined,
      detail: cv.missing ? 'Needs the Claude Code CLI, which runs local models too' : claudeOld ? `Local models run through Claude Code: ${claudeOld}` : slimBroken || local.detail,
    },
    ...(Object.fromEntries(ACP_IDS.map((id, i) => [id, acp[i]])) as Record<AcpId, ProviderHealth>),
    ...(Object.fromEntries(HOSTED_IDS.map((id) => [id, hostedHealth(id, hosted[id]?.hasKey ?? false, hosted[id]?.models ?? [], !cv.missing, claudeOld || slimBroken)])) as Record<
      HostedId,
      ProviderHealth
    >),
  };
}
