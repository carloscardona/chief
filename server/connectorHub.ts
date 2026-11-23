// Connectors, without code per connector. Chief finds them in three places:
//   - the user's ChatGPT apps and Codex MCP servers, through Codex (appServer.ts);
//   - the claude.ai connectors Claude Code loads (connectors.ts probes them);
//   - MCP servers the user adds in Settings (an address and an optional token).
// Each tool is sorted into "read" (runs freely), "ask" (waits for the user's OK) or "never", from
// the tool's own read-only / destructive labels when it has them, else from its name, with a
// "never" list on top. The user picks per connector: off, read, or read + changes with OK.
//
// Connectors Chief can call itself (ChatGPT apps, Codex servers, custom servers) reach agents
// through Chief's own MCP endpoint, /mcp/connectors/<agent token>, so any agent can use them —
// Claude, Codex, local — and Chief asks the user before each change. claude.ai connectors that
// exist nowhere else can only be used inside a Claude agent (connectors.ts).
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Access, Agent, ConnectorMode, ConnectorPref, ConnectorSummary, ConnectorToolInfo, ToolClass } from '../shared/types.ts';
import { LEGACY_ACCESS } from '../shared/types.ts';
import { HOME, changed, state } from './store.ts';
import * as appServer from './appServer.ts';
import { mcpCallTool, mcpListTools, forgetSession } from './mcpClient.ts';
import { hide, reveal, forget } from './secrets.ts';
import { checkUrl } from './webhook.ts';
import { shrink } from './web.ts';

// ---------------------------------------------------------------- sorting tools

/** Never available, whatever the tool says about itself: secrets, credentials and permissions, and
 *  deleting whole bases, workspaces, repositories or accounts. */
const NEVER_NAME = /(secret|credential|password|passwd|api_?key|access_?token|auth_?token|permission|private_?key|oauth)/i;
const NEVER_DELETE = /^(delete|remove|destroy|drop)_(base|workspace|repo|repository|project|account|organization|org|team|database|table|space)s?$/i;
/** Without a label, a name that starts with one of these reads. Anything else asks. */
const READ_VERB = /^(list|get|search|read|find|fetch|describe|query|analyze|count|display|ping|lookup|retrieve|view|show|preview)(_|$)/i;

export function classify(name: string, ann?: Record<string, unknown>): ToolClass {
  if (NEVER_NAME.test(name) || NEVER_DELETE.test(name)) return 'never';
  if (ann && typeof ann.readOnlyHint === 'boolean') return ann.readOnlyHint ? 'read' : 'ask';
  return READ_VERB.test(name) ? 'read' : 'ask';
}

// ---------------------------------------------------------------- the catalog

interface Tool {
  name: string;
  description: string;
  inputSchema?: unknown;
  readOnly?: boolean;
  destructive?: boolean;
  auto: ToolClass;
}
interface Entry {
  id: string;
  name: string;
  sources: Set<ConnectorSummary['sources'][number]>;
  /** How Chief calls it: a Codex server (and, for ChatGPT apps, the tool-name prefix), or a custom server. */
  hub?: { kind: 'codex'; server: string; prefix: string } | { kind: 'custom'; serverId: string };
  /** The claude.ai server name in Claude Code ("claude_ai_Airtable"), if it's there too. */
  claudeServer?: string;
  tools: Map<string, Tool>;
  error?: string;
}

const catalog = new Map<string, Entry>();
const normId = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
const NAMES: Record<string, string> = {
  github: 'GitHub',
  monday_com: 'monday.com',
  chatgpt_space: 'ChatGPT Space',
  google_drive: 'Google Drive',
  google_calendar: 'Google Calendar',
  linkedin: 'LinkedIn',
  godaddy: 'GoDaddy',
};
const nameOf = (id: string, given?: string) =>
  NAMES[id] ??
  given ??
  id
    .split('_')
    .map((w) => w[0]?.toUpperCase() + w.slice(1))
    .join(' ');
/** Codex's own servers and ChatGPT's internal apps: not the user's connectors. */
const CODEX_INTERNAL = new Set(['codex_app', 'computer-use', 'cua_repl', 'node_repl', 'openai']);
const APP_INTERNAL = new Set(['plugin_creator', 'plugin_management', 'safety_settings', 'codex_document_control', 'search_service']);

function entry(id: string, name?: string): Entry {
  let e = catalog.get(id);
  if (!e) catalog.set(id, (e = { id, name: nameOf(id, name), sources: new Set(), tools: new Map() }));
  return e;
}
function addTool(e: Entry, t: { name: string; description?: string; inputSchema?: unknown; annotations?: Record<string, unknown> }) {
  const a = t.annotations ?? {};
  e.tools.set(t.name, {
    name: t.name,
    description: String(t.description ?? '').slice(0, 1200),
    inputSchema: t.inputSchema,
    readOnly: typeof a.readOnlyHint === 'boolean' ? a.readOnlyHint : undefined,
    destructive: typeof a.destructiveHint === 'boolean' ? a.destructiveHint : undefined,
    auto: classify(t.name, t.annotations),
  });
}

// The latest from each source; the catalog is rebuilt from these.
let codexServers: appServer.HubServer[] = [];
let codexError = '';
let claudeInv: { servers: string[]; tools: string[] } = { servers: [], tools: [] };
const customTools = new Map<string, { tools: any[]; error?: string }>();

function rebuild() {
  catalog.clear();
  for (const s of codexServers) {
    if (CODEX_INTERNAL.has(s.name)) continue;
    if (s.name === 'codex_apps') {
      // One server holding every ChatGPT app; each tool is "<app>.<tool>".
      for (const t of s.tools) {
        const dot = t.name.indexOf('.');
        if (dot < 1) continue;
        const app = normId(t.name.slice(0, dot));
        if (APP_INTERNAL.has(app)) continue;
        const e = entry(app);
        e.sources.add('chatgpt');
        e.hub = { kind: 'codex', server: 'codex_apps', prefix: t.name.slice(0, dot + 1) };
        addTool(e, { ...t, name: t.name.slice(dot + 1) });
      }
    } else if (s.tools.length) {
      const e = entry(normId(s.name), s.name);
      e.sources.add('codex');
      e.hub = { kind: 'codex', server: s.name, prefix: '' };
      for (const t of s.tools) addTool(e, t);
    }
  }
  for (const c of customServers()) {
    const got = customTools.get(c.id);
    const e = entry(normId(c.name), c.name);
    e.sources.add('custom');
    e.hub = { kind: 'custom', serverId: c.id };
    if (got?.error) e.error = got.error;
    for (const t of got?.tools ?? []) addTool(e, t);
  }
  // claude.ai connectors: the same connector as a ChatGPT app is used through Chief; one that's
  // only on Claude can only be used by a Claude agent.
  for (const server of claudeInv.servers) {
    const m = /^claude_ai_(.+)$/.exec(server);
    if (!m) continue;
    const e = entry(normId(m[1]), m[1].replace(/_/g, ' '));
    e.sources.add('claude');
    e.claudeServer = server;
    if (e.hub) continue;
    for (const full of claudeInv.tools) if (full.startsWith(`mcp__${server}__`)) addTool(e, { name: full.slice(`mcp__${server}__`.length) });
  }
  for (const e of catalog.values())
    if (!e.tools.size && !e.error) e.error = e.sources.has('claude') ? 'No tools came through. It may need connecting again on claude.ai (Settings › Connectors).' : 'No tools came through.';
  publish();
}

// ---------------------------------------------------------------- preferences

/** Gmail, Calendar and Airtable were on/off switches before; "on" meant reading, plus sending or
 *  changing through an agent with the user's OK. That carries over as "edit". */
const LEGACY_PREF: Record<string, keyof typeof state.settings.connectors> = { gmail: 'email', google_calendar: 'calendar', airtable: 'airtable' };

export function prefOf(id: string): ConnectorPref {
  const p = state.settings.connectorPrefs?.[id];
  if (p) return p;
  const legacy = LEGACY_PREF[id];
  return { mode: legacy && state.settings.connectors?.[legacy] ? 'edit' : 'off' };
}

export function setPref(id: string, patch: { mode?: ConnectorMode; tool?: string; cls?: ToolClass | null }) {
  const e = catalog.get(id);
  if (!e) throw new Error('No such connector.');
  const p: ConnectorPref = { ...prefOf(id), overrides: { ...(prefOf(id).overrides ?? {}) } };
  if (patch.mode) {
    if (!['off', 'read', 'edit'].includes(patch.mode)) throw new Error('mode must be off, read or edit');
    p.mode = patch.mode;
  }
  if (patch.tool) {
    if (!e.tools.has(patch.tool)) throw new Error(`${e.name} has no tool ${patch.tool}.`);
    if (patch.cls && !['read', 'ask', 'never'].includes(patch.cls)) throw new Error('cls must be read, ask or never');
    if (!patch.cls || patch.cls === e.tools.get(patch.tool)!.auto) delete p.overrides![patch.tool];
    else p.overrides![patch.tool] = patch.cls;
  }
  if (!Object.keys(p.overrides!).length) delete p.overrides;
  state.settings.connectorPrefs = { ...state.settings.connectorPrefs, [id]: p };
  publish();
}

const clsOf = (e: Entry, t: Tool): ToolClass => prefOf(e.id).overrides?.[t.name] ?? t.auto;
const routeOf = (e: Entry): 'hub' | 'claude' => (e.hub ? 'hub' : 'claude');

function publish() {
  state.connectorCatalog = [...catalog.values()]
    .map((e) => {
      const counts = { read: 0, ask: 0, never: 0 };
      for (const t of e.tools.values()) counts[clsOf(e, t)]++;
      const custom = e.hub?.kind === 'custom' ? e.hub.serverId : undefined;
      return { id: e.id, name: e.name, sources: [...e.sources], route: routeOf(e), mode: prefOf(e.id).mode, counts, customId: custom, error: e.error };
    })
    .sort((a, b) => (a.mode === 'off' ? 1 : 0) - (b.mode === 'off' ? 1 : 0) || a.name.localeCompare(b.name));
  state.connectorsReady = state.connectorCatalog.filter((c) => c.mode !== 'off' && !c.error && c.counts.read + c.counts.ask > 0).map((c) => c.id);
  changed();
}

/** A connector's tools, for Settings. */
export function toolsOf(id: string): ConnectorToolInfo[] {
  const e = catalog.get(id);
  if (!e) throw new Error('No such connector.');
  return [...e.tools.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => ({ name: t.name, description: t.description.slice(0, 300), auto: t.auto, cls: clsOf(e, t), readOnly: t.readOnly, destructive: t.destructive }));
}

export const connectorName = (id: string) => catalog.get(id)?.name ?? nameOf(id);
export const routeFor = (id: string) => {
  const e = catalog.get(id);
  return e ? routeOf(e) : undefined;
};

// ---------------------------------------------------------------- grants

/** "email" → "gmail:read"; "airtable:edit" stays. Unknown shapes become "". */
export function normalizeAccess(a: string): string {
  const s = String(a ?? '').trim();
  if (LEGACY_ACCESS[s]) return LEGACY_ACCESS[s];
  const m = /^([a-z0-9_]+):(read|edit)$/.exec(s.toLowerCase());
  return m ? `${m[1]}:${m[2]}` : '';
}
const parse = (a: string) => {
  const [id, mode] = normalizeAccess(a).split(':') as [string, 'read' | 'edit'];
  return id ? { id, mode } : null;
};
export const grantsOf = (access: Access[] | undefined) => (access ?? []).map(parse).filter((g): g is { id: string; mode: 'read' | 'edit' } => !!g);

/** Why a grant can't be given now, or '' if it can. */
export function grantProblem(a: Access, approvalsOn: boolean): string {
  const g = parse(a);
  if (!g) return `“${a}” isn’t a connector grant (use "<connector>:read" or "<connector>:edit").`;
  const e = catalog.get(g.id);
  if (!e) return `There is no connector “${g.id}” (see "connectors" in your status).`;
  const mode = prefOf(g.id).mode;
  if (mode === 'off') return `${e.name} is switched off in Chief’s Settings › Connectors.`;
  if (g.mode === 'edit' && mode !== 'edit') return `${e.name} is set to read only in Settings › Connectors, so it can’t be given changes.`;
  if (g.mode === 'edit' && !approvalsOn) return `Changes in ${e.name} need approvals, which are off.`;
  if (e.error) return `${e.name} isn’t reachable right now (${e.error}).`;
  return '';
}

/** Grants that only work inside a Claude agent (their connector is only on claude.ai). */
// One Chief can't place (not found yet) counts as Claude-only: the work waits rather than moving
// somewhere the connector isn't.
export const claudeOnlyGrants = (access: Access[] | undefined) => grantsOf(access).filter((g) => routeFor(g.id) !== 'hub');
export const hubGrants = (access: Access[] | undefined) => grantsOf(access).filter((g) => routeFor(g.id) === 'hub');

/** For a Claude agent with claude-route grants: which claude.ai servers load, what runs freely,
 *  and what stays available but asks. Everything else is switched off (connectors.ts). */
export function claudeRoutePlan(access: Access[] | undefined): { server: string; allowed: string[]; askable: string[] }[] {
  const out: { server: string; allowed: string[]; askable: string[] }[] = [];
  for (const g of claudeOnlyGrants(access)) {
    const e = catalog.get(g.id);
    if (!e?.claudeServer || prefOf(g.id).mode === 'off') continue;
    const full = (t: Tool) => `mcp__${e.claudeServer}__${t.name}`;
    const tools = [...e.tools.values()];
    out.push({
      server: e.claudeServer,
      allowed: tools.filter((t) => clsOf(e, t) === 'read').map(full),
      askable: g.mode === 'edit' && prefOf(g.id).mode === 'edit' ? tools.filter((t) => clsOf(e, t) === 'ask').map(full) : [],
    });
  }
  return out;
}

/** Chief itself reads every connector that's on (never changes anything). */
export const pmAccess = (): Access[] => state.connectorsReady.map((id) => `${id}:read`);

// ---------------------------------------------------------------- the proxy agents talk to

/** What an agent sees: "<connector>__<tool>" for each tool its grants allow, on hub connectors. */
function exposed(access: Access[] | undefined) {
  const out = new Map<string, { e: Entry; t: Tool; cls: ToolClass }>();
  for (const g of hubGrants(access)) {
    const e = catalog.get(g.id);
    const mode = prefOf(g.id).mode;
    if (!e || mode === 'off') continue;
    for (const t of e.tools.values()) {
      const cls = clsOf(e, t);
      if (cls === 'never' || (cls === 'ask' && (g.mode !== 'edit' || mode !== 'edit'))) continue;
      out.set(`${e.id}__${t.name}`.slice(0, 64), { e, t, cls });
    }
  }
  return out;
}
export const exposedTools = (access: Access[] | undefined) => [...exposed(access).keys()];

/** Call a tool on a hub connector. */
export async function callHub(id: string, tool: string, args: Record<string, unknown>): Promise<any> {
  const e = catalog.get(id);
  if (!e?.hub) throw new Error(`${connectorName(id)} can’t be called by Chief.`);
  if (e.hub.kind === 'custom') {
    const c = customServers().find((x) => x.id === (e.hub as { serverId: string }).serverId);
    if (!c) throw new Error(`${e.name} was removed.`);
    return mcpCallTool({ url: c.url, token: reveal(`mcp.${c.id}.token`, c.token) }, tool, args);
  }
  return appServer.callTool(e.hub.server, e.hub.prefix + tool, args);
}

/** Plain wording for a change, for the approval card. Friendlier wording for known tools comes
 *  from `describe` (policy.ts), passed in to keep this module free of it. */
let describe: (id: string, tool: string, input: any) => { summary: string; reason: string } | null = () => null;
export const setDescriber = (fn: typeof describe) => (describe = fn);

type Ask = (agent: Agent, q: { tool: string; summary: string; reason: string; input: unknown }) => Promise<{ allow: boolean; message?: string; input?: Record<string, unknown> }>;
let ask: Ask | null = null;
let editedNote: (note: string) => string = (n) => n;
let noteFor: (input: unknown) => string | undefined = () => undefined;
/** approvals.ts hands these over at startup (it imports agents, which would make a cycle here). */
export function useApprovals(fns: { ask: Ask; editedMessage: (n: string) => string; editNoteFor: (input: unknown) => string | undefined }) {
  ask = fns.ask;
  editedNote = fns.editedMessage;
  noteFor = fns.editNoteFor;
}

const result = (text: string, isError = false) => ({ content: [{ type: 'text', text }], isError });

/** The MCP endpoint at /mcp/connectors/<agent token>. `access` is what this agent was granted. */
export async function connectorRpc(agent: Agent, access: Access[] | undefined, msg: any): Promise<object | null> {
  if (msg?.id === undefined) return null;
  const reply = (r: unknown) => ({ jsonrpc: '2.0', id: msg.id, result: r });
  switch (msg.method) {
    case 'initialize':
      return reply({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'connectors (through Chief)', version: '1.0' } });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({
        tools: [...exposed(access)].map(([name, { e, t, cls }]) => ({
          name,
          description: `${e.name}: ${t.description || t.name}${cls === 'ask' ? ' (Waits for the user’s OK in Chief.)' : ''}`.slice(0, 1500),
          inputSchema: (t.inputSchema as object) ?? { type: 'object', properties: {} },
        })),
      });
    case 'tools/call': {
      const name = String(msg.params?.name ?? '');
      const found = exposed(access).get(name);
      if (!found) return reply(result(`${name} isn’t available to you. Use only the connector tools you were given.`, true));
      const { e, t, cls } = found;
      let args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      let note: string | undefined;
      if (cls === 'ask') {
        if (!ask) return reply(result('Changes can’t be approved right now, so this wasn’t done.', true));
        const d = describe(e.id, t.name, args) ?? {
          summary: `${e.name}: ${t.name.replace(/_/g, ' ')}`,
          reason: t.destructive ? `Changes or deletes something in your ${e.name}` : `Changes something in your ${e.name}`,
        };
        const r = await ask(agent, { tool: `connector:${e.id}:${t.name}`, summary: d.summary, reason: d.reason, input: args });
        if (!r.allow) return reply(result(r.message ?? 'The user didn’t approve this, so it wasn’t done.', true));
        if (r.input) {
          args = r.input;
          note = noteFor(r.input);
        }
      }
      try {
        const out = await callHub(e.id, t.name, args);
        const text = Array.isArray(out?.content) ? out.content.map((b: any) => (b?.type === 'text' ? b.text : JSON.stringify(b))).join('\n') : JSON.stringify(out?.structuredContent ?? out ?? {});
        const body = agent.provider === 'local' ? shrink(text) : text;
        return reply(result(note ? `${editedNote(note)}\n\n${body}` : body, !!out?.isError));
      } catch (err: any) {
        return reply(result(`${e.name} failed: ${err?.message ?? err}`, true));
      }
    }
    default:
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
}

// ---------------------------------------------------------------- your own MCP servers

const FILE = path.join(HOME, 'connectors.json');
interface Custom {
  id: string;
  name: string;
  url: string;
  /** "keychain:mcp.<id>.token", or the token itself where the Keychain isn't used. */
  token?: string;
}
function customServers(): Custom[] {
  try {
    return (JSON.parse(fs.readFileSync(FILE, 'utf8')).servers ?? []) as Custom[];
  } catch {
    return [];
  }
}
function saveCustom(list: Custom[]) {
  if (!list.length) return void fs.rmSync(FILE, { force: true });
  fs.writeFileSync(FILE, JSON.stringify({ servers: list }, null, 2), { mode: 0o600 });
  fs.chmodSync(FILE, 0o600);
}

/** Add (or replace) an MCP server: checks the address, lists its tools, keeps the token in the Keychain. */
export async function addCustomServer(b: { name?: unknown; url?: unknown; token?: unknown }) {
  const name = String(b.name ?? '')
    .trim()
    .slice(0, 60);
  if (!name) throw new Error('Give the server a name.');
  const url = checkUrl(String(b.url ?? '')).toString();
  const token = String(b.token ?? '').trim();
  if (/[\r\n]/.test(token)) throw new Error('The token can’t contain line breaks.');
  const list = customServers();
  const old = list.find((c) => normId(c.name) === normId(name));
  const id = old?.id ?? `srv_${randomBytes(4).toString('hex')}`;
  const realToken = token || (old ? reveal(`mcp.${id}.token`, old.token) : undefined) || undefined;
  // It has to answer before it's saved.
  forgetSession(url);
  const tools = await mcpListTools({ url, token: realToken });
  const c: Custom = { id, name, url, token: realToken ? hide(`mcp.${id}.token`, realToken) : undefined };
  saveCustom([...list.filter((x) => x.id !== id), c]);
  customTools.set(id, { tools });
  rebuild();
  return { id: normId(name), tools: tools.length };
}

export function removeCustomServer(serverId: string) {
  const list = customServers();
  const c = list.find((x) => x.id === serverId);
  if (!c) throw new Error('No such server.');
  forget(`mcp.${c.id}.token`);
  forgetSession(c.url);
  customTools.delete(c.id);
  saveCustom(list.filter((x) => x.id !== serverId));
  rebuild();
}

// ---------------------------------------------------------------- refreshing

/** claude.ai connectors, from Claude Code's start-up (connectors.ts calls this after each probe). */
export function setClaudeInventory(inv: { servers: string[]; tools: string[] }) {
  claudeInv = inv;
  rebuild();
}

/** Re-read Codex and the user's own servers. */
export async function refreshCatalog() {
  if (state.mock) return rebuild();
  try {
    codexServers = await appServer.listServers();
    codexError = '';
  } catch (e: any) {
    codexError = String(e?.message ?? e);
    // Codex isn't installed: nothing to read there, and nothing wrong.
    if (notInstalled(codexError)) ((codexError = ''), (codexServers = []));
  }
  await Promise.all(
    customServers().map(async (c) => {
      try {
        customTools.set(c.id, { tools: await mcpListTools({ url: c.url, token: reveal(`mcp.${c.id}.token`, c.token) }) });
      } catch (e: any) {
        customTools.set(c.id, { tools: customTools.get(c.id)?.tools ?? [], error: String(e?.message ?? e) });
      }
    }),
  );
  rebuild();
}
/** Settings changed (e.g. the old on/off switches): recount and republish. */
export const republish = () => publish();
/** Codex isn't on this Mac (the error starting it says so), which is fine: it's optional. */
export const notInstalled = (err: string) => /ENOENT|not found|no such file/i.test(err);
export const hubStatus = () => {
  const err = codexError || appServer.lastError || '';
  return { codex: notInstalled(err) ? '' : err, connectors: catalog.size };
};

/** For tests: put sources in directly. */
export function _setSources(s: { codex?: appServer.HubServer[]; claude?: { servers: string[]; tools: string[] }; custom?: Record<string, any[]> }) {
  if (s.codex) codexServers = s.codex;
  if (s.claude) claudeInv = s.claude;
  for (const [id, tools] of Object.entries(s.custom ?? {})) customTools.set(id, { tools });
  rebuild();
}
