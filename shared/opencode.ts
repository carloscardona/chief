// OpenCode's free models (opencode.ai). OpenCode only lets its own program use them, so Chief runs
// that program (`opencode acp`, Agent Client Protocol over stdin/stdout) the way it runs Claude Code
// and Codex. This file is the part both the server and the Settings screen need: which version Chief
// installs, what each free model does with what you send it, the settings OpenCode always runs with,
// and how its tools and messages read in Chief's terms. The program itself: server/opencode.ts.

/** The version Chief installs and runs. A newer one is tried here first, then this is raised. */
export const OPENCODE_VERSION = '2.4.5';

/** What a free model's provider does with what you send it, from OpenCode's model page
 *  (opencode.ai/docs/console/models#free-models). Only the ones that keep nothing are switched on
 *  until the user chooses otherwise. */
export interface FreeTerms {
  keepsNothing: boolean;
  note: string;
}
const KEEPS_NOTHING: FreeTerms = { keepsNothing: true, note: 'Free · keeps nothing you send' };
const TRAINS: FreeTerms = { keepsNothing: false, note: 'Free · may use what you send to improve the model' };
const TERMS: Record<string, FreeTerms> = {
  'deepseek-v4.1-flash-free': KEEPS_NOTHING,
  'hy4-flash-free': KEEPS_NOTHING,
  'big-pickle': TRAINS,
  'tidepool-alpha-free': TRAINS,
  'seaglass-alpha-free': TRAINS,
  'iceman-free': TRAINS,
  'flint-40b-free': { keepsNothing: false, note: 'Free · may use what you send, and keeps it 30 days' },
  'nemotron-3.5-lightning-free': { keepsNothing: false, note: 'Free trial · logged; NVIDIA says not to send anything personal' },
  'nemotron-3.5-super-vl-free': { keepsNothing: false, note: 'Free trial · logged; NVIDIA says not to send anything personal' },
};

/** A free model's terms by its id (opencode/deepseek-v4.1-flash-free or deepseek-v4.1-flash-free).
 *  One Chief doesn't know yet is treated as one that may keep what you send. */
export function freeTerms(id: string): FreeTerms {
  return TERMS[id.replace(/^opencode\//, '')] ?? { keepsNothing: false, note: 'Free · check OpenCode’s page for what it keeps' };
}

/** The settings OpenCode always runs with, whatever is in the project folder (that's switched off
 *  too, see server/opencode.ts). Every step asks, so Chief's own rules (server/policy.ts) decide it,
 *  never OpenCode's defaults, which allow everything. Nothing that changes files on its own
 *  (formatters), runs extra model requests (warming), shares sessions or updates itself. Chief keeps
 *  its own snapshots of the folder, so OpenCode's are off. */
export function opencodeConfig() {
  return {
    permissions: [{ action: '*', resource: '*', effect: 'ask' }],
    update: 'disable',
    share: 'disabled',
    snapshots: false,
    formatter: false,
    lsp: false,
    warming: false,
  };
}

/** One of OpenCode's tool calls, as ACP describes it. */
export interface AcpToolCall {
  toolCallId?: string;
  name?: string;
  title?: string;
  kind?: string;
  rawInput?: any;
  locations?: { path?: string }[];
}

/** An OpenCode tool call in Claude Code's terms, which Chief's rules, activity list and approval
 *  cards understand: write → Write, edit → Edit, shell → Bash and so on. A tool Chief doesn't know
 *  keeps its own name, and the rules ask the user about it. */
export function chiefTool(t: AcpToolCall): { tool: string; input: Record<string, unknown> } {
  const i = t.rawInput && typeof t.rawInput === 'object' ? t.rawInput : {};
  const where = String(i.path ?? i.filePath ?? t.locations?.[0]?.path ?? '');
  switch (t.name) {
    case 'write':
      return { tool: 'Write', input: { file_path: where, content: String(i.content ?? '') } };
    case 'edit':
      return { tool: 'Edit', input: { file_path: where, old_string: String(i.oldString ?? ''), new_string: String(i.newString ?? '') } };
    case 'shell':
    case 'bash':
      return { tool: 'Bash', input: { command: String(i.command ?? t.title ?? ''), ...(i.workdir ? { cwd: String(i.workdir) } : {}) } };
    case 'read':
      return { tool: 'Read', input: { file_path: where } };
    case 'glob':
      return { tool: 'Glob', input: { pattern: String(i.pattern ?? t.title ?? ''), path: where } };
    case 'grep':
      return { tool: 'Grep', input: { pattern: String(i.pattern ?? ''), path: where } };
    case 'webfetch':
      return { tool: 'WebFetch', input: { url: String(i.url ?? '') } };
    case 'websearch':
      return { tool: 'WebSearch', input: { query: String(i.query ?? '') } };
    case 'todowrite':
      return { tool: 'TodoWrite', input: i };
    default:
      return { tool: `OpenCode ${String(t.name ?? t.kind ?? 'tool')}`, input: i };
  }
}

/** The text of a tool call's result, as ACP sends it. */
function resultText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .map((c: any) => (c?.type === 'content' ? c.content?.text : c?.type === 'diff' ? `Changed ${c.path}` : c?.type === 'terminal' ? '' : c?.text))
    .filter((x) => typeof x === 'string' && x)
    .join('\n')
    .slice(0, 20_000);
}

/** What Chief shows of an OpenCode turn, provider-neutral (the Norm events in server/providers.ts). */
export type AcpEvent =
  | { kind: 'delta'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; toolId: string; name: string; input: unknown }
  | { kind: 'tool_result'; toolId: string; output: string; isError: boolean }
  | { kind: 'todos'; todos: { text: string; status: 'pending' | 'in_progress' | 'completed' }[] }
  | { kind: 'cost'; usd: number };

/** What a turn has seen so far: text being written, tool calls already shown. */
export interface AcpState {
  text: string;
  thinking: string;
  /** The last complete message written, for the turn's result. */
  last: string;
  shown: Set<string>;
  finished: Set<string>;
  /** Each step's tool name: OpenCode gives it when it announces the step, not in every update. */
  names: Map<string, string>;
}
export const acpState = (): AcpState => ({ text: '', thinking: '', last: '', shown: new Set(), finished: new Set(), names: new Map() });

/** Text and thinking stream in pieces; a tool call or the end of the turn completes them. */
export function flushText(st: AcpState, emit: (e: AcpEvent) => void) {
  if (st.thinking.trim()) emit({ kind: 'thinking', text: st.thinking.trim() });
  st.thinking = '';
  if (st.text.trim()) {
    st.last = st.text.trim();
    emit({ kind: 'text', text: st.last });
  }
  st.text = '';
}

/** One `session/update` from OpenCode, as Chief's events. A tool call is shown once its input is
 *  known (OpenCode first announces it empty), and its result once it's finished. */
export function readUpdate(u: any, emit: (e: AcpEvent) => void, st: AcpState) {
  switch (u?.sessionUpdate) {
    case 'agent_message_chunk': {
      const t = u.content?.type === 'text' ? String(u.content.text ?? '') : '';
      if (!t) return;
      if (st.thinking) {
        emit({ kind: 'thinking', text: st.thinking.trim() });
        st.thinking = '';
      }
      st.text += t;
      emit({ kind: 'delta', text: t });
      return;
    }
    case 'agent_thought_chunk':
      if (u.content?.type === 'text') st.thinking += String(u.content.text ?? '');
      return;
    case 'tool_call':
    case 'tool_call_update': {
      const id = String(u.toolCallId ?? '');
      if (!id) return;
      if (u.name) st.names.set(id, String(u.name));
      const hasInput = u.rawInput && typeof u.rawInput === 'object' && Object.keys(u.rawInput).length > 0;
      const done = u.status === 'completed' || u.status === 'failed';
      if (!st.shown.has(id) && (hasInput || done)) {
        flushText(st, emit);
        st.shown.add(id);
        const { tool, input } = chiefTool({ ...u, name: st.names.get(id) ?? u.name });
        emit({ kind: 'tool', toolId: id, name: tool, input });
      }
      if (done && st.shown.has(id) && !st.finished.has(id)) {
        st.finished.add(id);
        emit({ kind: 'tool_result', toolId: id, output: resultText(u.content) || (u.status === 'failed' ? 'Failed' : 'Done'), isError: u.status === 'failed' });
      }
      return;
    }
    case 'plan': {
      const entries = Array.isArray(u.entries) ? u.entries : [];
      const status = (s: unknown) => (s === 'completed' || s === 'in_progress' ? s : 'pending');
      emit({ kind: 'todos', todos: entries.filter((e: any) => typeof e?.content === 'string').map((e: any) => ({ text: e.content, status: status(e.status) })) });
      return;
    }
    case 'usage_update': {
      const usd = Number(u.cost?.amount);
      if (Number.isFinite(usd) && u.cost?.currency === 'USD') emit({ kind: 'cost', usd });
      return;
    }
  }
}

/** The free models OpenCode offers, from the model choice in a new session (`configOptions`). */
export function modelsFrom(configOptions: unknown): { id: string; label: string; note: string }[] {
  const model = Array.isArray(configOptions) ? configOptions.find((o: any) => o?.id === 'model') : null;
  const options = Array.isArray(model?.options) ? model.options : [];
  return options
    .filter((o: any) => typeof o?.value === 'string' && /^opencode\/[A-Za-z0-9][\w.:-]{0,100}$/.test(o.value))
    .map((o: any) => ({ id: o.value, label: String(o.name ?? o.value).replace(/^OpenCode \/ /, ''), note: freeTerms(o.value).note }));
}
