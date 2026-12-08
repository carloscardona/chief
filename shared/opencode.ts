// OpenCode's free models (opencode.ai). OpenCode only lets its own program use them, so Chief runs
// that program (`opencode acp`, Agent Client Protocol over stdin/stdout) the way it runs Claude Code
// and Codex. This file is the part both the server and the Settings screen need: which version Chief
// installs, what each free model does with what you send it, the settings OpenCode always runs with,
// and how its tools read in Chief's terms. What every ACP agent shares is in shared/acp.ts; the
// program itself: server/opencode.ts.

import { modelOptions, type AcpToolCall } from './acp.ts';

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

/** The free models OpenCode offers, from the model choice in a new session (`configOptions`). */
export function modelsFrom(configOptions: unknown): { id: string; label: string; note: string }[] {
  return modelOptions(configOptions)
    .filter((o) => /^opencode\/[A-Za-z0-9][\w.:-]{0,100}$/.test(o.value))
    .map((o) => ({ id: o.value, label: o.name.replace(/^OpenCode \/ /, ''), note: freeTerms(o.value).note }));
}
