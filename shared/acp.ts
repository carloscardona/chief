// The Agent Client Protocol (agentclientprotocol.com), the part any ACP agent shares: which agents
// Chief runs this way, and how their messages read as Chief's events. Each agent's own settings,
// tool names and models are in its file (OpenCode: shared/opencode.ts); the program is driven by
// server/acp.ts.

/** The agents Chief runs over ACP. Each is a provider of its own (its limits, models, health), runs
 *  agents only, never Chief itself, and asks Chief about every step (server/acp.ts). */
export type AcpId = 'opencode';
export const ACP_IDS: AcpId[] = ['opencode'];
export const isAcpId = (p: unknown): p is AcpId => ACP_IDS.includes(p as AcpId);

/** A tool call, as ACP describes it. */
export interface AcpToolCall {
  toolCallId?: string;
  name?: string;
  title?: string;
  kind?: string;
  rawInput?: any;
  locations?: { path?: string }[];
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

/** What Chief shows of an ACP agent's turn, provider-neutral (the Norm events in server/providers.ts). */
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
  /** The agent's tool calls in Chief's terms (OpenCode: chiefTool in shared/opencode.ts). */
  toChief: (t: AcpToolCall) => { tool: string; input: Record<string, unknown> };
}
export const acpState = (toChief: AcpState['toChief']): AcpState => ({ text: '', thinking: '', last: '', shown: new Set(), finished: new Set(), names: new Map(), toChief });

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

/** One `session/update` from the agent, as Chief's events. A tool call is shown once its input is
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
        const { tool, input } = st.toChief({ ...u, name: st.names.get(id) ?? u.name });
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

/** The models an agent offers, from the model choice in a new session (`configOptions`). */
export function modelOptions(configOptions: unknown): { value: string; name: string }[] {
  const model = Array.isArray(configOptions) ? configOptions.find((o: any) => o?.id === 'model') : null;
  const options = Array.isArray(model?.options) ? model.options : [];
  return options.filter((o: any) => typeof o?.value === 'string').map((o: any) => ({ value: o.value, name: String(o.name ?? o.value) }));
}
