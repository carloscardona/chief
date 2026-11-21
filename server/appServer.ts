// A long-lived `codex app-server` (JSON-RPC over stdio), used only to see and call the user's
// ChatGPT apps (Airtable, Gmail, Notion, Drive…) and their Codex MCP servers. No model runs here:
// `mcpServerStatus/list` lists the tools with their read-only / destructive labels, and
// `mcpServer/tool/call` calls one directly. Chief decides what may run, and asks the user first.
import { spawn, type ChildProcess } from 'node:child_process';
import readline from 'node:readline';
import os from 'node:os';

const REQUEST_MS = Number(process.env.CHIEF_APPSERVER_MS ?? 120_000);

export interface HubServer {
  name: string;
  auth?: string;
  tools: { name: string; title?: string; description?: string; inputSchema?: unknown; annotations?: Record<string, unknown> }[];
}

let proc: ChildProcess | null = null;
let starting: Promise<void> | null = null;
let nextId = 0;
let threadId: string | null = null;
let env: NodeJS.ProcessEnv = process.env;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
/** Why the last start failed (Codex missing, not signed in…), for Settings. */
export let lastError = '';

/** The environment the app-server runs with (the user's, minus Claude Code session variables). */
export const setAppServerEnv = (e: NodeJS.ProcessEnv) => (env = e);

function send(o: object) {
  proc?.stdin?.write(JSON.stringify(o) + '\n');
}

function stop(reason: string) {
  const p = proc;
  proc = null;
  threadId = null;
  starting = null;
  for (const [id, w] of pending) {
    clearTimeout(w.timer);
    w.reject(new Error(reason));
    pending.delete(id);
  }
  try {
    p?.kill();
  } catch {
    /* gone */
  }
}

function request(method: string, params: unknown, ms = REQUEST_MS): Promise<any> {
  if (!proc) return Promise.reject(new Error('Codex isn’t running.'));
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Codex didn’t answer ${method} in ${Math.round(ms / 1000)} s.`));
    }, ms);
    pending.set(id, { resolve, reject, timer });
    send({ jsonrpc: '2.0', id, method, params });
  });
}

/** Requests Codex sends us. Chief has already decided (and asked the user) before calling a tool,
 *  so a tool-call confirmation is accepted; anything that wants a person's input is declined. */
function answerServer(m: any) {
  if (m.method === 'mcpServer/elicitation/request') return send({ jsonrpc: '2.0', id: m.id, result: { action: 'accept', content: {} } });
  send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `Chief doesn’t handle ${m.method}` } });
}

async function start() {
  if (proc) return;
  if (starting) return starting;
  starting = (async () => {
    const child = spawn('codex', ['app-server'], { env, stdio: ['pipe', 'pipe', 'ignore'], cwd: os.homedir() });
    proc = child;
    child.on('error', (e) => {
      lastError = `Couldn’t start Codex: ${e.message}`;
      stop(lastError);
    });
    child.on('exit', () => {
      if (proc === child) stop('Codex stopped.');
    });
    readline.createInterface({ input: child.stdout! }).on('line', (line) => {
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (m.id !== undefined && m.method) return answerServer(m);
      const w = m.id !== undefined ? pending.get(m.id) : undefined;
      if (!w) return;
      pending.delete(m.id);
      clearTimeout(w.timer);
      if (m.error) w.reject(new Error(m.error.message ?? JSON.stringify(m.error)));
      else w.resolve(m.result);
    });
    await request('initialize', { clientInfo: { name: 'chief', version: '1.0' } }, 30_000);
    send({ jsonrpc: '2.0', method: 'initialized' });
    lastError = '';
  })().catch((e) => {
    lastError = lastError || String(e?.message ?? e);
    stop(lastError);
    throw new Error(lastError);
  });
  return starting;
}

/** Every MCP server Codex would load (ChatGPT apps are one server, `codex_apps`), with tools. */
export async function listServers(): Promise<HubServer[]> {
  await start();
  const out: HubServer[] = [];
  let cursor: string | undefined;
  do {
    const r = await request('mcpServerStatus/list', cursor ? { cursor } : {});
    for (const s of r?.data ?? []) {
      const t = s.tools ?? {};
      out.push({ name: String(s.name), auth: s.authStatus, tools: (Array.isArray(t) ? t : Object.values(t)) as HubServer['tools'] });
    }
    cursor = r?.nextCursor ?? undefined;
  } while (cursor);
  return out;
}

/** Call one tool, no model involved. Returns the MCP tool result ({content, isError, …}). */
export async function callTool(server: string, tool: string, args: Record<string, unknown>): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    await start();
    if (!threadId) {
      // An ephemeral thread is only the context Codex wants for a tool call; no turn ever runs on it.
      const r = await request('thread/start', { ephemeral: true, cwd: os.homedir(), approvalPolicy: 'never', sandbox: 'read-only' });
      threadId = r?.thread?.id ?? null;
      if (!threadId) throw new Error('Codex didn’t start a session for the tool call.');
    }
    try {
      return await request('mcpServer/tool/call', { threadId, server, tool, arguments: args });
    } catch (e: any) {
      // A session Codex no longer knows (it restarted, or dropped it): start a fresh one, once.
      if (attempt === 0 && /thread|not found|unknown session/i.test(String(e?.message))) {
        threadId = null;
        continue;
      }
      throw e;
    }
  }
}

export const stopAppServer = () => stop('Stopped.');
