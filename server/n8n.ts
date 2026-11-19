// n8n, the automation app on this Mac. Two things, both set up by Carlos in Settings › n8n:
// 1. Chief can run his n8n workflows (the ones he marked "Available in MCP" in n8n). Chief's server
//    talks to n8n's instance-level MCP server itself, so the access token never reaches an agent,
//    and a workflow set to "Asks first" only runs after his OK in the approval inbox.
// 2. Chief sends its own events (agent finished or failed, waiting for your OK, check-ins, usage
//    limits, reminders, failed bot messages) to an n8n Webhook node, which routes them anywhere.
// n8n never gets a way to approve, answer or change anything in Chief.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { N8N_EVENTS, type N8nDelivery, type N8nEvent, type N8nMode, type N8nWorkflow } from '../shared/types.ts';
import { HOME, changed, state, uid } from './store.ts';
import { RETRY_MS, checkUrl, postJson, rateLimiter } from './webhook.ts';

const FILE = path.join(HOME, 'n8n.json');
/** One MCP request; execute_workflow itself returns at once, the run is followed separately. */
const RPC_TIMEOUT_MS = Number(process.env.CHIEF_N8N_RPC_MS ?? 30_000);
/** Longest Chief follows one run before giving up on it. */
const RUN_LIMIT_MS = Number(process.env.CHIEF_N8N_RUN_MS ?? 15 * 60_000);
const POLL_MS = Number(process.env.CHIEF_N8N_POLL_MS ?? 1500);
const LIST_TTL_MS = 60_000;
const MAX_OUTPUT = 8000;
const KEEP_OUTBOX = 100;
/** Off by default: every finished agent is a lot of events. */
export const DEFAULT_EVENTS: N8nEvent[] = N8N_EVENTS.filter((e) => e !== 'agent.finished');

interface Config {
  url: string;
  token: string;
  modes: Record<string, N8nMode>;
  eventsUrl?: string;
  eventsSecret?: string;
  events?: N8nEvent[];
  /** Let Chief's agents build, change and fix workflows (off until Carlos turns it on). */
  build?: boolean;
  /** Workflows Chief's agents created. */
  built?: { id: string; name: string; at: number; agentId: string }[];
}

function read(): Config | null {
  try {
    const c = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return c && typeof c === 'object' ? { modes: {}, ...c } : null;
  } catch {
    return null;
  }
}
let config = read();
let workflows: N8nWorkflow[] = [];
let listedAt = 0;
let lastError: string | undefined;
/** Recent failed runs of workflows Chief knows (for check-ins), refreshed in the background. */
let failures: { workflowId: string; name: string; executionId: string; at: number }[] = [];

function write() {
  if (!config) return void fs.rmSync(FILE, { force: true });
  fs.writeFileSync(FILE, JSON.stringify(config), { mode: 0o600 });
  fs.chmodSync(FILE, 0o600);
}

function publish() {
  const failed = state.n8nOutbox.filter((d) => d.status === 'failed').length;
  const lastFail = [...state.n8nOutbox].reverse().find((d) => d.status === 'failed' || d.lastError);
  state.n8n = {
    configured: !!config?.url && !!config.token,
    url: config?.url,
    workflows: workflows.map((w) => ({ ...w, mode: modeOf(w.id), builtByChief: isBuilt(w.id) || undefined })),
    build: !!config?.build,
    built: config?.built?.length ? config.built.map(({ id, name, at }) => ({ id, name, at })) : undefined,
    failures: failures.length ? failures : undefined,
    checkedAt: listedAt || undefined,
    error: lastError,
    events: config?.eventsUrl
      ? { configured: true, host: new URL(config.eventsUrl).host, on: config.events ?? DEFAULT_EVENTS, failed: failed || undefined, lastError: lastFail?.lastError }
      : { configured: false, on: config?.events ?? DEFAULT_EVENTS },
  };
}
publish();

const modeOf = (id: string): N8nMode => config?.modes?.[id] ?? 'ask';
export const isBuilt = (id: string) => !!config?.built?.some((b) => b.id === id);
export const buildEnabled = () => !!(config?.url && config.token && config.build);

/** n8n's address: this Mac or the tailnet over http, anywhere else only over https. */
function checkN8nUrl(raw: string) {
  const u = checkUrl(raw || 'http://localhost:5678');
  u.pathname = u.pathname.replace(/\/+(mcp-server\/http\/?)?$/, '');
  u.search = '';
  u.hash = '';
  return u.toString().replace(/\/$/, '');
}

// ---------------------------------------------------------------- MCP client (streamable HTTP)

let session: string | undefined;
let ready = false;
let nextId = 0;

class McpHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function rpc(c: { url: string; token: string }, method: string, params: unknown, notification = false): Promise<any> {
  const id = ++nextId;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${c.token}`,
    'User-Agent': 'Chief',
  };
  if (session) headers['Mcp-Session-Id'] = session;
  let res: Response;
  try {
    res = await fetch(`${c.url}/mcp-server/http`, {
      method: 'POST',
      headers,
      body: JSON.stringify(notification ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id, method, params }),
      redirect: 'manual',
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
  } catch (e: any) {
    if (e?.name === 'TimeoutError') throw new Error(`n8n didn’t answer in ${RPC_TIMEOUT_MS / 1000} s.`);
    throw new Error(`Couldn’t reach n8n at ${c.url} (${e?.cause?.code ?? e?.message ?? e}). Is it running?`);
  }
  const sid = res.headers.get('mcp-session-id');
  if (sid) session = sid;
  if (res.status === 401 || res.status === 403) throw new McpHttpError(res.status, 'n8n didn’t accept the access token. Copy a fresh one from n8n › Settings › Instance-level MCP.');
  if (res.status === 404 && !session) throw new McpHttpError(404, 'n8n’s MCP server is off. In n8n, open Settings › Instance-level MCP and turn it on.');
  if (notification) return;
  const text = await res.text();
  if (!res.ok) throw new McpHttpError(res.status, `n8n answered HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
  let msg: any;
  if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
        .join('\n');
      if (!data) continue;
      try {
        const j = JSON.parse(data);
        if (j?.id === id) msg = j;
      } catch {
        /* not JSON */
      }
    }
  } else {
    try {
      msg = JSON.parse(text);
    } catch {
      throw new Error('n8n sent something that isn’t an MCP reply.');
    }
  }
  if (!msg) throw new Error('n8n didn’t send an answer.');
  if (msg.error) throw new Error(`n8n: ${msg.error.message ?? JSON.stringify(msg.error)}`);
  return msg.result;
}

const textOf = (r: any) => (Array.isArray(r?.content) ? r.content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('\n') : '');

/** One MCP request inside a session. Starts (or restarts, once, after n8n restarted) the session as needed. */
async function inSession(method: string, params: unknown, c = config): Promise<any> {
  if (!c?.url || !c.token) throw new Error('n8n isn’t connected. Set it up in Settings › n8n.');
  for (let attempt = 0; ; attempt++) {
    try {
      if (!ready) {
        session = undefined;
        await rpc(c, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Chief', version: '1.0' } });
        await rpc(c, 'notifications/initialized', {}, true);
        ready = true;
      }
      return await rpc(c, method, params);
    } catch (e) {
      const expired = e instanceof McpHttpError && (e.status === 404 || e.status === 400) && ready;
      ready = false;
      if (expired && attempt === 0) continue;
      throw e;
    }
  }
}

/** n8n's own tool result, as is (for the agents' proxy). */
export const callRaw = (name: string, args: Record<string, unknown>) => inSession('tools/call', { name, arguments: args });
/** n8n's own tool list. */
export const listTools = async (): Promise<any[]> => (await inSession('tools/list', {}))?.tools ?? [];

/** Call one of n8n's MCP tools and unwrap its answer. */
export async function call(name: string, args: Record<string, unknown>, c = config): Promise<any> {
  const r = await inSession('tools/call', { name, arguments: args }, c);
  const text = textOf(r);
  if (r?.isError) throw new Error(`n8n: ${text.slice(0, 600) || 'the tool failed'}`);
  if (r?.structuredContent) return r.structuredContent;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const resetSession = () => {
  ready = false;
  session = undefined;
};

// ---------------------------------------------------------------- workflows

/** The workflows Carlos made available to MCP in n8n (cached for a minute). */
export async function listWorkflows(force = false, c = config): Promise<N8nWorkflow[]> {
  if (!force && c === config && Date.now() - listedAt < LIST_TTL_MS) return workflows;
  try {
    const r = await call('search_workflows', { limit: 200, sortBy: 'name:asc' }, c);
    const data: any[] = Array.isArray(r?.data) ? r.data : Array.isArray(r?.workflows) ? r.workflows : Array.isArray(r?.items) ? r.items : Array.isArray(r) ? r : [];
    if (c === config) console.log(`[chief] n8n: ${data.length} workflow${data.length === 1 ? '' : 's'} seen, ${data.filter((w) => w?.availableInMCP !== false).length} available to MCP${data.length ? '' : ` (reply keys: ${r && typeof r === 'object' ? Object.keys(r).join(', ') || 'none' : typeof r})`}`);
    const list = data
      .filter((w) => w && w.id && w.availableInMCP !== false)
      .map((w) => ({ id: String(w.id), name: String(w.name ?? `Workflow ${w.id}`), description: w.description ? String(w.description).slice(0, 400) : undefined, active: !!w.active, mode: 'ask' as N8nMode }));
    if (c === config) {
      workflows = list;
      listedAt = Date.now();
      lastError = undefined;
      publish();
      changed();
    }
    return list;
  } catch (e: any) {
    if (c === config) {
      lastError = e.message;
      publish();
      changed();
    }
    throw e;
  }
}

/** Workflows Chief may use (not Off), by id or name. */
async function findWorkflow(ref: string) {
  const want = ref.trim().toLowerCase();
  const pick = (list: N8nWorkflow[]) => list.find((w) => w.id === ref.trim()) ?? list.find((w) => w.name.toLowerCase() === want);
  let w = pick(await listWorkflows());
  if (!w) w = pick(await listWorkflows(true));
  if (!w || modeOf(w.id) === 'off') throw new Error(`No n8n workflow "${ref}" that Chief may use. Call list_n8n_workflows to see them.`);
  return { ...w, mode: modeOf(w.id) };
}

/** For the PM: what's available and how each one is started. */
export async function workflowsForPM() {
  const list = (await listWorkflows()).filter((w) => modeOf(w.id) !== 'off');
  return list.map((w) => ({ id: w.id, name: w.name, description: w.description, published: w.active, needs_ok: modeOf(w.id) === 'ask' }));
}

export async function workflowDetails(ref: string) {
  const w = await findWorkflow(ref);
  const d = await call('get_workflow_details', { workflowId: w.id, detailLevel: 'execution' });
  const nodes: any[] = d?.workflow?.nodes ?? d?.workflow?.activeVersion?.nodes ?? [];
  const triggers = nodes.filter((n) => /trigger|webhook/i.test(String(n?.type ?? ''))).map((n) => ({ name: n.name, type: String(n.type).replace(/^n8n-nodes-base\./, '') }));
  return {
    id: w.id,
    name: w.name,
    description: w.description,
    published: d?.workflow?.active ?? w.active,
    needs_ok: w.mode === 'ask',
    how_to_start: d?.triggerInfo ?? undefined,
    triggers: triggers.length ? triggers : undefined,
  };
}

export interface RunArgs {
  workflow: string;
  trigger?: string;
  input_type?: 'chat' | 'form' | 'webhook';
  chat_input?: string;
  form_data?: Record<string, unknown>;
  body?: Record<string, unknown>;
  query?: Record<string, string>;
  method?: string;
}

type InputKind = 'chat' | 'form' | 'webhook';
/** How this n8n wants execute_workflow's inputs. n8n's docs show a `type` field and a webhook
 *  `method`; n8n 2.48 rejects both. Chief starts with the plain shape and learns from n8n's errors. */
const shape = { type: false, method: false };

function inputsFor(a: RunArgs, kind?: InputKind) {
  const type = kind ?? a.input_type ?? (a.chat_input != null ? 'chat' : a.form_data ? 'form' : a.body || a.query ? 'webhook' : undefined);
  if (!type) return undefined;
  const t = shape.type ? { type } : {};
  if (type === 'chat') return { ...t, chatInput: String(a.chat_input ?? '') };
  if (type === 'form') return { ...t, formData: a.form_data ?? {} };
  const method = (a.method ?? (a.body ? 'POST' : 'GET')).toUpperCase();
  return { ...t, webhookData: { ...(shape.method ? { method } : {}), ...(a.query ? { query: a.query } : {}), ...(a.body ? { body: a.body } : {}) } };
}

/** Read n8n's complaint about the inputs and adjust. False when there's nothing to change. */
function learn(error: string, state: { kind?: InputKind }): boolean {
  const KEY: Record<string, InputKind> = { webhookData: 'webhook', chatInput: 'chat', formData: 'form' };
  const needs = /requires inputs matching \{\s*(webhookData|chatInput|formData)/i.exec(error);
  if (needs && !state.kind) return void (state.kind = KEY[needs[1]]), true;
  if (/unrecognized key\(s\)[^']*'type'/i.test(error) && shape.type) return void (shape.type = false), true;
  if (/unrecognized key\(s\)[^']*'method'/i.test(error) && shape.method) return void (shape.method = false), true;
  if (/\btype\b[^.]*(required|invalid discriminator)/i.test(error) && !shape.type) return void (shape.type = true), true;
  if (/\bmethod\b[^.]*required/i.test(error) && !shape.method) return void (shape.method = true), true;
  return false;
}

const clip = (s: string, n = MAX_OUTPUT) => (s.length > n ? `${s.slice(0, n)}\n… (${s.length - n} more characters)` : s);

/** What the run produced: the last node's items, else the error, else whatever n8n sent. */
function outputOf(r: any): { output?: string; error?: string } {
  const data = r?.data ?? r?.execution?.data;
  const rd = data?.resultData;
  const err = rd?.error?.message ?? r?.execution?.error?.message ?? (typeof r?.error === 'string' ? r.error : undefined);
  const last = rd?.lastNodeExecuted;
  const runs = last ? rd?.runData?.[last] : undefined;
  const items = runs?.at?.(-1)?.data?.main?.[0];
  if (Array.isArray(items)) return { output: clip(JSON.stringify(items.map((i: any) => i?.json ?? i), null, 1)), error: err };
  if (data) return { output: clip(typeof data === 'string' ? data : JSON.stringify(data)), error: err };
  return { error: err };
}

export interface RunResult {
  workflow: string;
  status: string;
  execution_id?: string;
  seconds: number;
  output?: string;
  error?: string;
}

const RUNNING = new Set(['new', 'running', 'unknown']);

/** Start a workflow (its published version) and follow it until it finishes. */
export async function runWorkflow(w: { id: string; name: string }, a: RunArgs): Promise<RunResult> {
  const started = Date.now();
  const secs = () => Math.round((Date.now() - started) / 100) / 10;
  const tried: { kind?: InputKind } = {};
  let r: any;
  for (let attempt = 0; attempt < 4; attempt++) {
    const inputs = inputsFor(a, tried.kind);
    let error = '';
    try {
      r = await call('execute_workflow', { workflowId: w.id, executionMode: 'production', ...(a.trigger ? { triggerNodeName: a.trigger } : {}), ...(inputs ? { inputs } : {}) });
      if (r?.status !== 'error') break;
      error = String(r?.error ?? '');
    } catch (e: any) {
      error = String(e?.message ?? e);
      r = { status: 'error', error };
    }
    if (!learn(error, tried)) break;
  }
  if (r?.status === 'error' || !r?.executionId) return { workflow: w.name, status: 'error', seconds: secs(), error: String(r?.error ?? 'n8n didn’t start it') };
  const executionId = String(r.executionId);
  while (Date.now() - started < RUN_LIMIT_MS) {
    await new Promise((res) => setTimeout(res, POLL_MS));
    let e: any;
    try {
      e = await call('get_workflow_execution', { workflowId: w.id, executionId, includeData: true, truncateData: 4000 });
    } catch (err: any) {
      // n8n restarting or busy: keep following.
      if (Date.now() - started > RUN_LIMIT_MS / 2) return { workflow: w.name, status: 'unknown', execution_id: executionId, seconds: secs(), error: err.message };
      continue;
    }
    const status = String(e?.execution?.status ?? 'unknown');
    if (RUNNING.has(status) && e?.execution && !e.execution.stoppedAt) continue;
    return { workflow: w.name, status, execution_id: executionId, seconds: secs(), ...outputOf(e) };
  }
  return { workflow: w.name, status: 'still running', execution_id: executionId, seconds: secs(), error: `Chief stopped following it after ${RUN_LIMIT_MS / 60_000} min; it may still finish in n8n.` };
}

export { findWorkflow };

// ---------------------------------------------------------------- settings

/** Connect (or change the address or token). Checks it works before saving. */
export async function saveN8n(b: { url?: unknown; token?: unknown }) {
  const url = checkN8nUrl(typeof b.url === 'string' && b.url.trim() ? b.url : config?.url ?? '');
  const token = typeof b.token === 'string' && b.token.trim() ? b.token.trim() : config?.token ?? '';
  if (!token) throw new Error('Paste n8n’s MCP access token (n8n › Settings › Instance-level MCP).');
  if (/[\r\n\s]/.test(token)) throw new Error('The token can’t contain spaces or line breaks.');
  const next: Config = { modes: {}, ...(config ?? {}), url, token };
  resetSession();
  try {
    await listWorkflows(true, next);
  } finally {
    resetSession();
  }
  config = next;
  write();
  const list = await listWorkflows(true);
  return { workflows: list.length };
}

export async function refreshN8n() {
  return { workflows: (await listWorkflows(true)).length };
}

export function removeN8n() {
  if (!config) return;
  // Keep the events part if it's set: they're independent.
  if (config.eventsUrl) config = { ...config, url: '', token: '', modes: {} };
  else config = null;
  workflows = [];
  listedAt = 0;
  lastError = undefined;
  resetSession();
  write();
  publish();
  changed();
}

export function setMode(id: string, mode: unknown) {
  if (mode !== 'ask' && mode !== 'auto' && mode !== 'off') throw new Error('Mode must be ask, auto or off.');
  if (!config) throw new Error('n8n isn’t connected.');
  config.modes = { ...config.modes, [id]: mode };
  write();
  publish();
  changed();
}

/** Settings › n8n › Let Chief build and fix workflows. */
export function setBuild(on: boolean) {
  if (!config?.url) throw new Error('Connect n8n first.');
  config.build = on;
  write();
  publish();
  changed();
  if (on) void logBuildTools();
}

/** A workflow an agent created: Chief may keep changing it freely until it's published. */
export function recordBuilt(id: string, name: string, agentId: string) {
  if (!config || isBuilt(id)) return;
  config.built = [...(config.built ?? []), { id, name, at: Date.now(), agentId }].slice(-200);
  write();
  listedAt = 0;
  publish();
  changed();
}

/** Which of the building tools this n8n has (they arrived over several n8n versions). */
async function logBuildTools() {
  try {
    const names = new Set((await listTools()).map((t) => t?.name));
    const want = ['get_workflow_sdk_reference', 'search_nodes', 'validate_workflow', 'create_workflow_from_code', 'update_workflow', 'test_workflow', 'publish_workflow', 'search_workflow_executions'];
    const missing = want.filter((w) => !names.has(w));
    console.log(`[chief] n8n: ${names.size} MCP tools${missing.length ? `; missing for building: ${missing.join(', ')}` : '; all building tools present'}`);
  } catch (e: any) {
    console.log(`[chief] n8n: couldn’t list tools (${e.message})`);
  }
}

let failuresAt = 0;
/** Failed runs since the last day, of workflows available to Chief or built by it. */
export async function refreshFailures() {
  if (!buildEnabled()) return void (failures = []);
  const since = new Date(Date.now() - 36 * 3600_000).toISOString();
  const r = await call('search_workflow_executions', { status: ['error', 'crashed'], startedAfter: since, limit: 50 });
  const list: any[] = Array.isArray(r?.data) ? r.data : [];
  const known = new Map([...workflows.map((w) => [w.id, w.name] as const), ...(config?.built ?? []).map((b) => [b.id, b.name] as const)]);
  failures = list
    .filter((e) => known.has(String(e.workflowId)))
    .map((e) => ({ workflowId: String(e.workflowId), name: known.get(String(e.workflowId))!, executionId: String(e.id), at: Date.parse(e.startedAt ?? e.stoppedAt ?? '') || Date.now() }));
  failuresAt = Date.now();
  publish();
  changed();
}
export const recentFailures = (since: number) => failures.filter((f) => f.at > since);

/** Where Chief's events go. A secret is made the first time and shown once. */
export function saveEvents(b: { url?: unknown; on?: unknown; newSecret?: unknown }) {
  const url = typeof b.url === 'string' && b.url.trim() ? checkUrl(b.url).toString() : config?.eventsUrl;
  if (!url) throw new Error('Paste the n8n Webhook node’s production URL.');
  const on = Array.isArray(b.on) ? (b.on.filter((e) => (N8N_EVENTS as readonly string[]).includes(e)) as N8nEvent[]) : config?.events ?? DEFAULT_EVENTS;
  const fresh = !config?.eventsSecret || b.newSecret === true;
  const secret = fresh ? `chief_evt_${randomBytes(24).toString('base64url')}` : config!.eventsSecret!;
  config = { url: '', token: '', modes: {}, ...(config ?? {}), eventsUrl: url, eventsSecret: secret, events: on };
  write();
  publish();
  changed();
  return fresh ? { secret, header: 'X-Chief-Secret' } : {};
}

export function removeEvents() {
  if (!config) return;
  const { eventsUrl: _u, eventsSecret: _s, ...rest } = config;
  config = rest.url ? rest : null;
  for (const d of state.n8nOutbox) if (d.status === 'pending') Object.assign(d, { status: 'failed', lastError: 'Events to n8n were turned off', nextAt: undefined });
  write();
  publish();
  changed();
}

// ---------------------------------------------------------------- events out

const limiter = rateLimiter(30);
let chiefUrl = '';
/** Chief's address for links in events (the tailnet one when there is one). */
export const setChiefUrl = (u: string) => (chiefUrl = u.replace(/\/$/, ''));

const send = (payload: unknown) => {
  limiter.hit();
  return postJson(config!.eventsUrl!, { 'X-Chief-Secret': config!.eventsSecret ?? '' }, payload, 'n8n events');
};

export interface EventInfo {
  title: string;
  text?: string;
  /** A path in Chief, like "/?approvals". */
  path?: string;
  agent?: { id: string; name: string; status: string; provider: string; project?: string };
  approval?: { id: string; summary: string };
}

/** Something happened in Chief: queue it for n8n if Carlos wants that event. */
export function emit(event: N8nEvent, info: EventInfo) {
  if (!config?.eventsUrl) return;
  if (!(config.events ?? DEFAULT_EVENTS).includes(event)) return;
  const id = uid('evt');
  const base = state.remote?.url || chiefUrl;
  const payload = {
    event,
    id,
    at: new Date().toISOString(),
    title: info.title.slice(0, 200),
    text: info.text ? clip(info.text, 2000) : undefined,
    link: base ? `${base.replace(/\/$/, '')}${info.path ?? '/'}` : undefined,
    agent: info.agent,
    approval: info.approval,
  };
  state.n8nOutbox.push({ id, event, at: Date.now(), payload, attempts: 0, nextAt: Date.now(), status: 'pending' });
  const extra = state.n8nOutbox.length - KEEP_OUTBOX;
  if (extra > 0) {
    // Drop the oldest finished ones first.
    let drop = extra;
    state.n8nOutbox = state.n8nOutbox.filter((d) => !(drop > 0 && d.status !== 'pending' && drop--));
  }
  changed();
  void deliver();
}

let busy = false;
/** Send what's due. Runs on a timer too, so events queued before a restart still go out. */
export async function deliver() {
  if (busy) return;
  busy = true;
  try {
    for (const d of state.n8nOutbox) {
      if (d.status !== 'pending' || (d.nextAt ?? 0) > Date.now()) continue;
      if (!config?.eventsUrl) break;
      if (limiter.over()) break;
      const r = await send(d.payload);
      d.attempts++;
      if (r.ok) Object.assign(d, { status: 'sent', nextAt: undefined, lastError: undefined });
      else if (r.retry && d.attempts <= RETRY_MS.length) Object.assign(d, { lastError: r.error, nextAt: Date.now() + RETRY_MS[d.attempts - 1] });
      else Object.assign(d, { status: 'failed', lastError: r.error, nextAt: undefined } satisfies Partial<N8nDelivery>);
      publish();
      changed();
    }
  } finally {
    busy = false;
  }
}

export async function testEvents() {
  if (!config?.eventsUrl) throw new Error('Set the Webhook node’s address first.');
  const r = await send({ event: 'test', id: uid('evt'), at: new Date().toISOString(), title: 'Test from Chief', text: 'If you can see this in n8n, Chief’s events reach your workflow.' });
  if (!r.ok) throw new Error(`The test didn’t go through: ${r.error}.${r.status === 404 ? ' Is the workflow published (or, for the test URL, listening)?' : r.status === 401 || r.status === 403 ? ' Check the Header Auth credential uses the secret Chief showed you.' : ''}`);
  return { status: r.status };
}

export function startN8n() {
  setInterval(() => void deliver(), 3000).unref();
  // Failed runs, for check-ins: every 20 minutes while building is on.
  setInterval(() => {
    if (buildEnabled() && Date.now() - failuresAt > 20 * 60_000) refreshFailures().catch(() => {});
  }, 60_000).unref();
  // Learn the workflow list at start, quietly.
  if (config?.url && config.token) listWorkflows(true).then(() => (config?.build ? logBuildTools() : undefined)).catch(() => {});
}
