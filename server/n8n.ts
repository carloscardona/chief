// n8n, the automation app. The user can connect two: the one on this Mac ("local") and a hosted one
// ("cloud", e.g. yourname.app.n8n.cloud), both set up in Settings › Bots and n8n.
// 1. Chief can run the user's n8n workflows (the ones they marked "Available in MCP" in n8n). Chief's server
//    talks to each n8n's instance-level MCP server itself, so the access tokens never reach an
//    agent, and a workflow set to "Asks first" only runs after their OK in the approval inbox.
// 2. Chief sends its own events (agent finished or failed, waiting for your OK, check-ins, usage
//    limits, reminders, failed bot messages) to an n8n Webhook node, which routes them anywhere.
// n8n never gets a way to approve, answer or change anything in Chief.
// The two instances can use the same workflow ids, so inside Chief a workflow is "local:<id>" or
// "cloud:<id>" (its ref).
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { N8N_EVENTS, type N8nDelivery, type N8nEvent, type N8nMode, type N8nSlot, type N8nWorkflow } from '../shared/types.ts';
import { HOME, changed, state, uid } from './store.ts';
import { RETRY_MS, checkUrl, postJson, rateLimiter } from './webhook.ts';
import { forget, hide, isPlain, reveal } from './secrets.ts';

export type Slot = N8nSlot;
export const SLOTS: Slot[] = ['local', 'cloud'];
export const SLOT_NAME: Record<Slot, string> = { local: 'local', cloud: 'cloud' };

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

interface Inst {
  url: string;
  token: string;
  modes: Record<string, N8nMode>;
  /** Let Chief's agents build, change and fix workflows here (off until the user turns it on). */
  build?: boolean;
  /** Workflows Chief's agents created here. */
  built?: { id: string; name: string; at: number; agentId: string }[];
}
interface Config {
  instances: Partial<Record<Slot, Inst>>;
  eventsUrl?: string;
  eventsSecret?: string;
  events?: N8nEvent[];
}

/** On this Mac or the tailnet: plain http is fine there. */
function isHere(url: string) {
  try {
    const h = new URL(url).hostname;
    return h === 'localhost' || h === '127.0.0.1' || /\.ts\.net$/i.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(h);
  } catch {
    return true;
  }
}

/** The saved config. A file from before there were two instances (one url and token at the top)
 *  becomes the local one, or the cloud one if its address is elsewhere; nothing set is lost. */
export function readConfig(file = FILE): { config: Config; migrated: boolean } {
  let raw: any;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { config: { instances: {} }, migrated: false };
  }
  if (!raw || typeof raw !== 'object') return { config: { instances: {} }, migrated: false };
  let config: Config;
  let migrated = false;
  if (raw.instances && typeof raw.instances === 'object') {
    const instances: Config['instances'] = {};
    for (const s of SLOTS) if (raw.instances[s]?.url && raw.instances[s]?.token) instances[s] = { modes: {}, ...raw.instances[s] };
    config = { ...raw, instances };
  } else {
    const { url, token, modes, build, built, ...rest } = raw;
    config = { ...rest, instances: {} };
    if (url && token) config.instances[isHere(url) ? 'local' : 'cloud'] = { url, token, modes: modes ?? {}, build, built };
    migrated = !!url;
  }
  // Tokens are in the Keychain; one still in the file moves there when the file is saved.
  for (const s of SLOTS) {
    const inst = config.instances[s];
    if (!inst) continue;
    if (isPlain(inst.token)) migrated = true;
    inst.token = reveal(`n8n.${s}.token`, inst.token)!;
  }
  if (isPlain(config.eventsSecret)) migrated = true;
  config.eventsSecret = reveal('n8n.eventsSecret', config.eventsSecret);
  return { config, migrated };
}

const loaded = readConfig();
let config: Config = loaded.config;

/** What Chief knows about one instance right now (not saved). */
interface Live {
  session?: string;
  ready: boolean;
  workflows: N8nWorkflow[];
  listedAt: number;
  lastError?: string;
  /** Recent failed runs of workflows Chief knows (for check-ins), refreshed in the background. */
  failures: { workflowId: string; name: string; executionId: string; at: number }[];
  failuresAt: number;
  /** How this n8n wants execute_workflow's inputs (see inputsFor). */
  shape: { type: boolean; method: boolean };
}
const blankLive = (): Live => ({ ready: false, workflows: [], listedAt: 0, failures: [], failuresAt: 0, shape: { type: false, method: false } });
const live: Record<Slot, Live> = { local: blankLive(), cloud: blankLive() };

function write() {
  if (!Object.keys(config.instances).length && !config.eventsUrl) {
    for (const s of SLOTS) forget(`n8n.${s}.token`);
    forget('n8n.eventsSecret');
    return void fs.rmSync(FILE, { force: true });
  }
  const instances: Config['instances'] = {};
  for (const s of SLOTS) {
    const inst = config.instances[s];
    if (inst) instances[s] = { ...inst, token: hide(`n8n.${s}.token`, inst.token)! };
    else forget(`n8n.${s}.token`);
  }
  if (!config.eventsSecret) forget('n8n.eventsSecret');
  const onDisk = { ...config, instances, eventsSecret: hide('n8n.eventsSecret', config.eventsSecret) };
  fs.writeFileSync(FILE, JSON.stringify(onDisk), { mode: 0o600 });
  fs.chmodSync(FILE, 0o600);
}
if (loaded.migrated) write();

export const connected = (): Slot[] => SLOTS.filter((s) => config.instances[s]?.url && config.instances[s]?.token);
export const refOf = (slot: Slot, id: string) => `${slot}:${id}`;
/** "local:abc" → its slot and id. A plain id belongs to the only instance connected, if just one is. */
export function parseRef(ref: string): { slot: Slot; id: string } | null {
  const m = /^(local|cloud):(.+)$/.exec(ref.trim());
  if (m) return { slot: m[1] as Slot, id: m[2] };
  const c = connected();
  return c.length === 1 ? { slot: c[0], id: ref.trim() } : null;
}
/** A workflow's name as Chief shows it: with its instance when both are connected. */
export const labelOf = (w: { name: string; instance: Slot }) => (connected().length > 1 ? `${w.name} (${w.instance})` : w.name);

const modeOf = (slot: Slot, id: string): N8nMode => config.instances[slot]?.modes?.[id] ?? 'ask';
export const isBuilt = (slot: Slot, id: string) => !!config.instances[slot]?.built?.some((b) => b.id === id);
/** Building is on for this instance, or (no slot) for any. */
export const buildEnabled = (slot?: Slot) => (slot ? !!(connected().includes(slot) && config.instances[slot]?.build) : connected().some((s) => config.instances[s]?.build));
export const buildSlots = (): Slot[] => connected().filter((s) => config.instances[s]?.build);

function publish() {
  const failed = state.n8nOutbox.filter((d) => d.status === 'failed').length;
  const lastFail = [...state.n8nOutbox].reverse().find((d) => d.status === 'failed' || d.lastError);
  const instances = connected().map((s) => {
    const c = config.instances[s]!;
    const L = live[s];
    return {
      slot: s,
      url: c.url,
      workflows: L.workflows.map((w) => ({ ...w, mode: modeOf(s, w.id), builtByChief: isBuilt(s, w.id) || undefined })),
      checkedAt: L.listedAt || undefined,
      error: L.lastError,
      build: !!c.build,
      built: c.built?.length ? c.built.map(({ id, name, at }) => ({ id, name, at })) : undefined,
    };
  });
  const failures = connected().flatMap((s) => live[s].failures.map((f) => ({ ...f, instance: s, ref: refOf(s, f.workflowId) })));
  state.n8n = {
    configured: instances.length > 0,
    instances,
    workflows: instances.flatMap((i) => i.workflows),
    build: buildEnabled(),
    failures: failures.length ? failures : undefined,
    events: config.eventsUrl
      ? { configured: true, host: new URL(config.eventsUrl).host, on: config.events ?? DEFAULT_EVENTS, failed: failed || undefined, lastError: lastFail?.lastError }
      : { configured: false, on: config.events ?? DEFAULT_EVENTS },
  };
}
publish();

/** n8n's address. Local: this Mac or the tailnet over http, or https. Cloud: https only. */
function checkN8nUrl(raw: string, slot: Slot) {
  const u = checkUrl(raw || (slot === 'local' ? 'http://localhost:5678' : ''));
  // (Tests run a fake cloud n8n over plain http.)
  if (slot === 'cloud' && u.protocol !== 'https:' && process.env.CHIEF_N8N_TEST_HTTP !== '1') throw new Error('The cloud n8n address must start with https://, like https://yourname.app.n8n.cloud');
  u.pathname = u.pathname.replace(/\/+(mcp-server\/http\/?)?$/, '');
  u.search = '';
  u.hash = '';
  return u.toString().replace(/\/$/, '');
}

// ---------------------------------------------------------------- MCP client (streamable HTTP)

let nextId = 0;

class McpHttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function rpc(c: { url: string; token: string }, L: Live, method: string, params: unknown, notification = false): Promise<any> {
  const id = ++nextId;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${c.token}`,
    'User-Agent': 'Chief',
  };
  if (L.session) headers['Mcp-Session-Id'] = L.session;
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
  if (sid) L.session = sid;
  if (res.status === 401 || res.status === 403) throw new McpHttpError(res.status, 'n8n didn’t accept the access token. Copy a fresh one from n8n › Settings › Instance-level MCP.');
  if (res.status === 404 && !L.session) throw new McpHttpError(404, 'n8n’s MCP server is off. In n8n, open Settings › Instance-level MCP and turn it on.');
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

const textOf = (r: any) =>
  Array.isArray(r?.content)
    ? r.content
        .filter((b: any) => b?.type === 'text')
        .map((b: any) => b.text)
        .join('\n')
    : '';

const notConnected = (slot: Slot) => new Error(`The ${slot} n8n isn’t connected. Set it up in Settings › Bots and n8n.`);

/** One MCP request inside a session. Starts (or restarts, once, after n8n restarted) the session as needed. */
async function inSession(c: Inst | undefined, L: Live, slot: Slot, method: string, params: unknown): Promise<any> {
  if (!c?.url || !c.token) throw notConnected(slot);
  for (let attempt = 0; ; attempt++) {
    try {
      if (!L.ready) {
        L.session = undefined;
        await rpc(c, L, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Chief', version: '1.0' } });
        await rpc(c, L, 'notifications/initialized', {}, true);
        L.ready = true;
      }
      return await rpc(c, L, method, params);
    } catch (e) {
      const expired = e instanceof McpHttpError && (e.status === 404 || e.status === 400) && L.ready;
      L.ready = false;
      if (expired && attempt === 0) continue;
      throw e;
    }
  }
}
const session = (slot: Slot, method: string, params: unknown) => inSession(config.instances[slot], live[slot], slot, method, params);

/** n8n's own tool result, as is (for the agents' proxy). */
export const callRaw = (slot: Slot, name: string, args: Record<string, unknown>) => session(slot, 'tools/call', { name, arguments: args });
/** n8n's own tool list. */
export const listTools = async (slot: Slot): Promise<any[]> => (await session(slot, 'tools/list', {}))?.tools ?? [];

function unwrap(r: any) {
  const text = textOf(r);
  if (r?.isError) throw new Error(`n8n: ${text.slice(0, 600) || 'the tool failed'}`);
  if (r?.structuredContent) return r.structuredContent;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
/** Call one of n8n's MCP tools and unwrap its answer. */
export async function call(slot: Slot, name: string, args: Record<string, unknown>): Promise<any> {
  return unwrap(await session(slot, 'tools/call', { name, arguments: args }));
}

// ---------------------------------------------------------------- workflows

function parseList(r: any, slot: Slot): { all: number; list: N8nWorkflow[] } {
  const data: any[] = Array.isArray(r?.data) ? r.data : Array.isArray(r?.workflows) ? r.workflows : Array.isArray(r?.items) ? r.items : Array.isArray(r) ? r : [];
  const list = data
    .filter((w) => w && w.id && w.availableInMCP !== false)
    .map((w) => ({
      id: String(w.id),
      ref: refOf(slot, String(w.id)),
      instance: slot,
      name: String(w.name ?? `Workflow ${w.id}`),
      description: w.description ? String(w.description).slice(0, 400) : undefined,
      active: !!w.active,
      mode: 'ask' as N8nMode,
    }));
  return { all: data.length, list };
}

/** The workflows the user made available to MCP on one instance (cached for a minute). */
export async function listWorkflows(slot: Slot, force = false): Promise<N8nWorkflow[]> {
  const L = live[slot];
  if (!force && Date.now() - L.listedAt < LIST_TTL_MS) return L.workflows;
  try {
    const r = await call(slot, 'search_workflows', { limit: 200, sortBy: 'name:asc' });
    const { all, list } = parseList(r, slot);
    console.log(`[chief] n8n (${slot}): ${all} workflow${all === 1 ? '' : 's'} seen, ${list.length} available to MCP`);
    L.workflows = list;
    L.listedAt = Date.now();
    L.lastError = undefined;
    publish();
    changed();
    return list;
  } catch (e: any) {
    L.lastError = e.message;
    publish();
    changed();
    throw e;
  }
}

/** Every connected instance's workflows. An instance that can't be reached is skipped (its error shows in Settings). */
async function allWorkflows(force = false): Promise<N8nWorkflow[]> {
  const lists = await Promise.all(connected().map((s) => listWorkflows(s, force).catch(() => live[s].workflows)));
  return lists.flat();
}

/** A workflow Chief may use (not Off), by ref ("cloud:abc"), id or name. A name may end in
 *  "(local)" or "(cloud)"; a name on both instances needs that. */
async function findWorkflow(ref: string) {
  if (!connected().length) throw new Error('n8n isn’t connected. The user can connect it in Settings › Bots and n8n.');
  const raw = ref.trim();
  const tagged = /^(.*?)\s*\((local|cloud)\)$/i.exec(raw);
  const onlySlot = tagged ? (tagged[2].toLowerCase() as Slot) : undefined;
  const name = (tagged ? tagged[1] : raw).toLowerCase();
  const explicit = /^(local|cloud):(.+)$/.exec(raw);
  const pick = (list: N8nWorkflow[]) => {
    if (explicit) return list.filter((w) => w.instance === explicit[1] && w.id === explicit[2]);
    const scoped = onlySlot ? list.filter((w) => w.instance === onlySlot) : list;
    const byId = scoped.filter((w) => w.id === raw);
    return byId.length ? byId : scoped.filter((w) => w.name.toLowerCase() === name);
  };
  let found = pick(await allWorkflows());
  if (!found.length) found = pick(await allWorkflows(true));
  if (found.length > 1)
    throw new Error(
      `There’s an n8n workflow "${found[0].name}" on both instances. Say which one: "${found[0].name} (local)" or "${found[0].name} (cloud)", or use its ref (${found.map((w) => w.ref).join(' or ')}).`,
    );
  const w = found[0];
  if (!w || modeOf(w.instance, w.id) === 'off') throw new Error(`No n8n workflow "${ref}" that Chief may use. Call list_n8n_workflows to see them.`);
  return { ...w, mode: modeOf(w.instance, w.id) };
}

/** For the PM: what's available, where, and how each one is started. */
export async function workflowsForPM() {
  const list = (await allWorkflows()).filter((w) => modeOf(w.instance, w.id) !== 'off');
  return list.map((w) => ({ ref: w.ref, name: labelOf(w), instance: w.instance, description: w.description, published: w.active, needs_ok: modeOf(w.instance, w.id) === 'ask' }));
}

export async function workflowDetails(ref: string) {
  const w = await findWorkflow(ref);
  const d = await call(w.instance, 'get_workflow_details', { workflowId: w.id, detailLevel: 'execution' });
  const nodes: any[] = d?.workflow?.nodes ?? d?.workflow?.activeVersion?.nodes ?? [];
  const triggers = nodes.filter((n) => /trigger|webhook/i.test(String(n?.type ?? ''))).map((n) => ({ name: n.name, type: String(n.type).replace(/^n8n-nodes-base\./, '') }));
  return {
    ref: w.ref,
    name: labelOf(w),
    instance: w.instance,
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
// How an n8n wants execute_workflow's inputs: n8n's docs show a `type` field and a webhook
// `method`; n8n 2.48 rejects both. Chief starts with the plain shape and learns from each
// instance's errors (live[slot].shape), since local and cloud can run different n8n versions.
type Shape = Live['shape'];

function inputsFor(a: RunArgs, shape: Shape, kind?: InputKind) {
  const type = kind ?? a.input_type ?? (a.chat_input != null ? 'chat' : a.form_data ? 'form' : a.body || a.query ? 'webhook' : undefined);
  if (!type) return undefined;
  const t = shape.type ? { type } : {};
  if (type === 'chat') return { ...t, chatInput: String(a.chat_input ?? '') };
  if (type === 'form') return { ...t, formData: a.form_data ?? {} };
  const method = (a.method ?? (a.body ? 'POST' : 'GET')).toUpperCase();
  return { ...t, webhookData: { ...(shape.method ? { method } : {}), ...(a.query ? { query: a.query } : {}), ...(a.body ? { body: a.body } : {}) } };
}

/** Read n8n's complaint about the inputs and adjust. False when there's nothing to change. */
function learn(error: string, state: { kind?: InputKind }, shape: Shape): boolean {
  const KEY: Record<string, InputKind> = { webhookData: 'webhook', chatInput: 'chat', formData: 'form' };
  const needs = /requires inputs matching \{\s*(webhookData|chatInput|formData)/i.exec(error);
  if (needs && !state.kind) return (void (state.kind = KEY[needs[1]]), true);
  if (/unrecognized key\(s\)[^']*'type'/i.test(error) && shape.type) return (void (shape.type = false), true);
  if (/unrecognized key\(s\)[^']*'method'/i.test(error) && shape.method) return (void (shape.method = false), true);
  if (/\btype\b[^.]*(required|invalid discriminator)/i.test(error) && !shape.type) return (void (shape.type = true), true);
  if (/\bmethod\b[^.]*required/i.test(error) && !shape.method) return (void (shape.method = true), true);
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
  if (Array.isArray(items))
    return {
      output: clip(
        JSON.stringify(
          items.map((i: any) => i?.json ?? i),
          null,
          1,
        ),
      ),
      error: err,
    };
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
export async function runWorkflow(w: { instance: Slot; id: string; name: string }, a: RunArgs): Promise<RunResult> {
  const slot = w.instance;
  const shape = live[slot].shape;
  const started = Date.now();
  const secs = () => Math.round((Date.now() - started) / 100) / 10;
  const tried: { kind?: InputKind } = {};
  let r: any;
  for (let attempt = 0; attempt < 4; attempt++) {
    const inputs = inputsFor(a, shape, tried.kind);
    let error = '';
    try {
      r = await call(slot, 'execute_workflow', { workflowId: w.id, executionMode: 'production', ...(a.trigger ? { triggerNodeName: a.trigger } : {}), ...(inputs ? { inputs } : {}) });
      if (r?.status !== 'error') break;
      error = String(r?.error ?? '');
    } catch (e: any) {
      error = String(e?.message ?? e);
      r = { status: 'error', error };
    }
    if (!learn(error, tried, shape)) break;
  }
  if (r?.status === 'error' || !r?.executionId) return { workflow: w.name, status: 'error', seconds: secs(), error: String(r?.error ?? 'n8n didn’t start it') };
  const executionId = String(r.executionId);
  while (Date.now() - started < RUN_LIMIT_MS) {
    await new Promise((res) => setTimeout(res, POLL_MS));
    let e: any;
    try {
      e = await call(slot, 'get_workflow_execution', { workflowId: w.id, executionId, includeData: true, truncateData: 4000 });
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

const asSlot = (v: unknown): Slot => {
  if (v === 'local' || v === 'cloud') return v;
  throw new Error('Say which n8n: local or cloud.');
};

/** Connect one instance (or change its address or token). Checks it works before saving. */
export async function saveN8n(b: { instance?: unknown; url?: unknown; token?: unknown }) {
  const slot = b.instance === undefined ? 'local' : asSlot(b.instance);
  const old = config.instances[slot];
  const url = checkN8nUrl(typeof b.url === 'string' && b.url.trim() ? b.url : (old?.url ?? ''), slot);
  const token = typeof b.token === 'string' && b.token.trim() ? b.token.trim() : (old?.token ?? '');
  if (!token) throw new Error('Paste n8n’s MCP access token (n8n › Settings › Instance-level MCP).');
  if (/[\r\n\s]/.test(token)) throw new Error('The token can’t contain spaces or line breaks.');
  const other = SLOTS.find((s) => s !== slot)!;
  if (config.instances[other]?.url === url) throw new Error(`That address is already connected as the ${other} n8n.`);
  const next: Inst = { modes: {}, ...(old ?? {}), url, token };
  // A new address is another n8n: its workflow ids mean nothing here, so modes and built start fresh.
  if (old && old.url !== url) Object.assign(next, { modes: {}, built: undefined });
  const probe = blankLive();
  await inSession(next, probe, slot, 'tools/call', { name: 'search_workflows', arguments: { limit: 1 } }).then(unwrap);
  config.instances[slot] = next;
  live[slot] = blankLive();
  write();
  const list = await listWorkflows(slot, true);
  if (next.build) void logBuildTools(slot);
  return { instance: slot, workflows: list.length };
}

export async function refreshN8n(slot?: Slot) {
  const slots = slot ? [slot] : connected();
  const counts = await Promise.all(slots.map(async (s) => (await listWorkflows(s, true)).length));
  return { workflows: counts.reduce((a, b) => a + b, 0) };
}

export function removeN8n(slot: Slot = 'local') {
  if (!config.instances[slot]) return;
  delete config.instances[slot];
  live[slot] = blankLive();
  write();
  publish();
  changed();
}

/** A workflow's mode, by ref ("local:abc"; a plain id works while only one n8n is connected). */
export function setMode(ref: string, mode: unknown) {
  if (mode !== 'ask' && mode !== 'auto' && mode !== 'off') throw new Error('Mode must be ask, auto or off.');
  const r = parseRef(ref);
  if (!r) throw new Error('Say which n8n the workflow is on (local:<id> or cloud:<id>).');
  const c = config.instances[r.slot];
  if (!c) throw notConnected(r.slot);
  c.modes = { ...c.modes, [r.id]: mode };
  write();
  publish();
  changed();
}

/** Settings › Bots and n8n › Let Chief build and fix workflows, per instance. */
export function setBuild(slot: Slot, on: boolean) {
  const c = config.instances[slot];
  if (!c?.url) throw new Error(`Connect the ${slot} n8n first.`);
  c.build = on;
  write();
  publish();
  changed();
  if (on) void logBuildTools(slot);
}

/** A workflow an agent created: Chief may keep changing it freely until it's published. */
export function recordBuilt(slot: Slot, id: string, name: string, agentId: string) {
  const c = config.instances[slot];
  if (!c || isBuilt(slot, id)) return;
  c.built = [...(c.built ?? []), { id, name, at: Date.now(), agentId }].slice(-200);
  write();
  live[slot].listedAt = 0;
  publish();
  changed();
}

/** Which of the building tools this n8n has (they arrived over several n8n versions). */
async function logBuildTools(slot: Slot) {
  try {
    const names = new Set((await listTools(slot)).map((t) => t?.name));
    const want = ['get_workflow_sdk_reference', 'search_nodes', 'validate_workflow', 'create_workflow_from_code', 'update_workflow', 'test_workflow', 'publish_workflow', 'search_workflow_executions'];
    const missing = want.filter((w) => !names.has(w));
    console.log(`[chief] n8n (${slot}): ${names.size} MCP tools${missing.length ? `; missing for building: ${missing.join(', ')}` : '; all building tools present'}`);
  } catch (e: any) {
    console.log(`[chief] n8n (${slot}): couldn’t list tools (${e.message})`);
  }
}

/** Failed runs since the last day and a half, of workflows available to Chief or built by it. */
export async function refreshFailures(slot?: Slot) {
  for (const s of slot ? [slot] : connected()) {
    const L = live[s];
    if (!buildEnabled(s)) {
      L.failures = [];
      continue;
    }
    const since = new Date(Date.now() - 36 * 3600_000).toISOString();
    const r = await call(s, 'search_workflow_executions', { status: ['error', 'crashed'], startedAfter: since, limit: 50 });
    const list: any[] = Array.isArray(r?.data) ? r.data : [];
    const known = new Map([...L.workflows.map((w) => [w.id, w.name] as const), ...(config.instances[s]?.built ?? []).map((b) => [b.id, b.name] as const)]);
    L.failures = list
      .filter((e) => known.has(String(e.workflowId)))
      .map((e) => ({ workflowId: String(e.workflowId), name: known.get(String(e.workflowId))!, executionId: String(e.id), at: Date.parse(e.startedAt ?? e.stoppedAt ?? '') || Date.now() }));
    L.failuresAt = Date.now();
  }
  publish();
  changed();
}
/** Failed runs since a time, from every instance. */
export const recentFailures = (since: number) => connected().flatMap((s) => live[s].failures.filter((f) => f.at > since).map((f) => ({ ...f, instance: s, ref: refOf(s, f.workflowId) })));

/** Where Chief's events go. A secret is made the first time and shown once. */
export function saveEvents(b: { url?: unknown; on?: unknown; newSecret?: unknown }) {
  const url = typeof b.url === 'string' && b.url.trim() ? checkUrl(b.url).toString() : config.eventsUrl;
  if (!url) throw new Error('Paste the n8n Webhook node’s production URL.');
  const on = Array.isArray(b.on) ? (b.on.filter((e) => (N8N_EVENTS as readonly string[]).includes(e)) as N8nEvent[]) : (config.events ?? DEFAULT_EVENTS);
  const fresh = !config.eventsSecret || b.newSecret === true;
  const secret = fresh ? `chief_evt_${randomBytes(24).toString('base64url')}` : config.eventsSecret!;
  config = { ...config, eventsUrl: url, eventsSecret: secret, events: on };
  write();
  publish();
  changed();
  return fresh ? { secret, header: 'X-Chief-Secret' } : {};
}

export function removeEvents() {
  const { eventsUrl: _u, eventsSecret: _s, ...rest } = config;
  config = rest;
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
  return postJson(config.eventsUrl!, { 'X-Chief-Secret': config.eventsSecret ?? '' }, payload, 'n8n events');
};

export interface EventInfo {
  title: string;
  text?: string;
  /** A path in Chief, like "/?approvals". */
  path?: string;
  agent?: { id: string; name: string; status: string; provider: string; project?: string };
  approval?: { id: string; summary: string };
}

/** Something happened in Chief: queue it for n8n if the user wants that event. */
export function emit(event: N8nEvent, info: EventInfo) {
  if (!config.eventsUrl) return;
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
      if (!config.eventsUrl) break;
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
  if (!config.eventsUrl) throw new Error('Set the Webhook node’s address first.');
  const r = await send({ event: 'test', id: uid('evt'), at: new Date().toISOString(), title: 'Test from Chief', text: 'If you can see this in n8n, Chief’s events reach your workflow.' });
  if (!r.ok)
    throw new Error(
      `The test didn’t go through: ${r.error}.${r.status === 404 ? ' Is the workflow published (or, for the test URL, listening)?' : r.status === 401 || r.status === 403 ? ' Check the Header Auth credential uses the secret Chief showed you.' : ''}`,
    );
  return { status: r.status };
}

export function startN8n() {
  setInterval(() => void deliver(), 3000).unref();
  // Failed runs, for check-ins: every 20 minutes for each instance with building on.
  setInterval(() => {
    for (const s of buildSlots()) if (Date.now() - live[s].failuresAt > 20 * 60_000) refreshFailures(s).catch(() => {});
  }, 60_000).unref();
  // Learn the workflow lists at start, quietly.
  for (const s of connected())
    listWorkflows(s, true)
      .then(() => (config.instances[s]?.build ? logBuildTools(s) : undefined))
      .catch(() => {});
}
