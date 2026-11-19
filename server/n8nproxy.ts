// The n8n tools an agent gets when Chief asks it to build or fix workflows. Chief serves them
// itself (one URL per agent) and passes each call on to n8n with Carlos's token, which the agent
// never sees. Reading and checking is free; building a new, unpublished workflow is free; changing
// his workflows, test runs (their nodes really run), publishing and restoring ask him first.
import type { Agent } from '../shared/types.ts';
import { askUser } from './approvals.ts';
import { buildEnabled, call, callRaw, findWorkflow, isBuilt, listTools, recordBuilt } from './n8n.ts';
import { addEvent, state } from './store.ts';

/** Only read or check: no OK needed. */
const FREE = new Set([
  'search_workflows',
  'get_workflow_details',
  'get_workflow_execution',
  'search_workflow_executions',
  'get_workflow_history',
  'get_workflow_version',
  'get_workflow_versions_diff',
  'list_workflow_tags',
  'search_projects',
  'search_folders',
  'list_credentials',
  'get_workflow_sdk_reference',
  'get_workflow_best_practices',
  'search_nodes',
  'get_node_types',
  'explore_node_resources',
  'validate_node_config',
  'validate_workflow',
  'prepare_workflow_pin_data',
]);
/** Always wait for Carlos. */
const ASK: Record<string, string> = {
  test_workflow: 'Test-run',
  publish_workflow: 'Publish',
  unpublish_workflow: 'Unpublish',
  restore_workflow_version: 'Restore an older version of',
  archive_workflow: 'Archive',
};
/** Decided per call (see below). Everything not listed is blocked. */
const SPECIAL = new Set(['create_workflow_from_code', 'update_workflow', 'execute_workflow']);
export const allowedTool = (name: string) => FREE.has(name) || name in ASK || SPECIAL.has(name);

const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const fail = (text: string) => ({ content: [{ type: 'text', text }], isError: true });

async function details(id: string): Promise<{ name: string; published: boolean }> {
  const known = state.n8n.workflows.find((w) => w.id === id)?.name ?? state.n8n.built?.find((b) => b.id === id)?.name;
  try {
    const d = await call('get_workflow_details', { workflowId: id, detailLevel: 'execution' });
    const w = d?.workflow ?? {};
    const published = !!(w.active || w.activeVersionId || ['published', 'partial'].includes(w.publicationStatus?.status));
    return { name: String(w.name ?? known ?? id), published };
  } catch {
    return { name: known ?? id, published: true };
  }
}

async function ok(agent: Agent, tool: string, summary: string, reason: string, input: unknown) {
  const r = await askUser(agent, { tool: `n8n-build:${tool}`, summary, reason, input });
  return r.allow ? null : fail(r.message ?? 'Carlos didn’t approve this, so it wasn’t done.');
}

/** One tools/call from an agent. */
async function callFor(agent: Agent, name: string, args: any) {
  if (!buildEnabled()) return fail('Building n8n workflows is switched off in Chief’s Settings › n8n.');
  if (!allowedTool(name)) return fail(`${name} isn’t available to Chief’s agents.`);
  const id = String(args?.workflowId ?? '');
  if (FREE.has(name)) return callRaw(name, args ?? {});

  if (name === 'create_workflow_from_code') {
    const r = await callRaw(name, args ?? {});
    const text = r?.content?.find?.((b: any) => b?.type === 'text')?.text ?? '';
    let j: any = r?.structuredContent;
    try {
      j ??= JSON.parse(text);
    } catch {
      /* not JSON */
    }
    const newId = j?.workflowId ?? j?.id ?? j?.workflow?.id;
    if (!r?.isError && newId) {
      const wname = String(j?.name ?? j?.workflow?.name ?? args?.name ?? newId);
      recordBuilt(String(newId), wname, agent.id);
      addEvent(agent.id, { kind: 'notice', text: `Built n8n workflow “${wname}” (not published)` });
    }
    return r;
  }

  if (name === 'update_workflow') {
    const d = await details(id);
    const n = Array.isArray(args?.operations) ? args.operations.length : 0;
    // A draft Chief built itself and nobody relies on yet: no need to ask about each edit.
    if (!(isBuilt(id) && !d.published)) {
      const denied = await ok(agent, name, `Change n8n workflow “${d.name}” (${n} edit${n === 1 ? '' : 's'})`, d.published ? 'It’s published, so the change affects it right away' : 'It’s one of your workflows', { workflow_id: id, operations: args?.operations });
      if (denied) return denied;
    }
    return callRaw(name, args ?? {});
  }

  if (name === 'execute_workflow') {
    // Same rule as when Chief runs one: the workflow's mode, and a test of a draft asks.
    let mode: string = 'ask';
    try {
      mode = (await findWorkflow(id)).mode;
    } catch {
      /* not one Chief may run on its own */
    }
    if (mode !== 'auto' || args?.executionMode === 'manual') {
      const d = await details(id);
      const denied = await ok(agent, name, `Run n8n workflow “${d.name}”${args?.executionMode === 'manual' ? ' (its draft)' : ''}`, 'It runs in n8n and can change things in other apps', { workflow_id: id, ...args });
      if (denied) return denied;
    }
    return callRaw(name, args ?? {});
  }

  // test_workflow, publish, unpublish, restore, archive.
  const d = await details(id);
  const reason =
    name === 'test_workflow'
      ? 'Its nodes really run (a Slack node really posts), with sample trigger data'
      : name === 'publish_workflow'
        ? 'Its trigger goes live (schedules start, the webhook answers)'
        : name === 'restore_workflow_version'
          ? 'Puts an older version back as the draft'
          : `It ${name === 'archive_workflow' ? 'moves the workflow to the archive' : 'stops its trigger'}`;
  const denied = await ok(agent, name, `${ASK[name]} n8n workflow “${d.name}”`, reason, { workflow_id: id, ...(name === 'test_workflow' ? { pinData: args?.pinData } : {}), ...(args?.versionId ? { versionId: args.versionId } : {}) });
  if (denied) return denied;
  return callRaw(name, args ?? {});
}

/** The MCP endpoint at /mcp/n8n/<agent token>. */
export async function proxyRpc(agent: Agent, msg: any): Promise<object | null> {
  if (msg?.id === undefined) return null;
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result });
  const error = (message: string) => ({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message } });
  try {
    switch (msg.method) {
      case 'initialize':
        return reply({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'n8n (through Chief)', version: '1.0' } });
      case 'ping':
        return reply({});
      case 'tools/list': {
        if (!buildEnabled() || !agent.n8n) return reply({ tools: [] });
        const tools = (await listTools()).filter((t) => allowedTool(String(t?.name)));
        return reply({
          tools: tools.map((t) => ({
            ...t,
            description: `${t.description ?? ''}${t.name in ASK || t.name === 'update_workflow' || t.name === 'execute_workflow' ? ' (May wait for the user’s OK in Chief.)' : ''}`.trim(),
          })),
        });
      }
      case 'tools/call': {
        if (!agent.n8n) return reply(fail('This agent has no n8n access.'));
        const name = String(msg.params?.name ?? '');
        const r = await callFor(agent, name, msg.params?.arguments ?? {});
        return reply(r);
      }
      default:
        return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
    }
  } catch (e: any) {
    // n8n unreachable or refusing: tell the agent as a tool result it can act on.
    return msg.method === 'tools/call' ? reply(fail(short(String(e?.message ?? e), 600))) : error(short(String(e?.message ?? e), 600));
  }
}

