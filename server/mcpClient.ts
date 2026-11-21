// A small MCP client over streamable HTTP, for MCP servers the user adds in Settings › Connectors
// (an address plus an optional token). One session per server, restarted once if it expires.

const TIMEOUT_MS = Number(process.env.CHIEF_MCP_CLIENT_MS ?? 60_000);

export interface McpEndpoint {
  url: string;
  token?: string;
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const sessions = new Map<string, { id?: string; ready: boolean }>();
let nextId = 0;

async function rpc(e: McpEndpoint, method: string, params: unknown, notification = false): Promise<any> {
  const s = sessions.get(e.url) ?? { ready: false };
  sessions.set(e.url, s);
  const id = ++nextId;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'User-Agent': 'Chief' };
  if (e.token) headers.Authorization = `Bearer ${e.token}`;
  if (s.id) headers['Mcp-Session-Id'] = s.id;
  let res: Response;
  try {
    res = await fetch(e.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(notification ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id, method, params }),
      // No redirects: it talks to the address the user gave and nowhere else.
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err: any) {
    if (err?.name === 'TimeoutError') throw new Error(`The server didn’t answer in ${TIMEOUT_MS / 1000} s.`);
    throw new Error(`Couldn’t reach ${new URL(e.url).host} (${err?.cause?.code ?? err?.message ?? err}).`);
  }
  const sid = res.headers.get('mcp-session-id');
  if (sid) s.id = sid;
  if (res.status === 401 || res.status === 403) throw new HttpError(res.status, 'The server didn’t accept the token.');
  if (res.status >= 300 && res.status < 400) throw new HttpError(res.status, 'The server tried to redirect; Chief only talks to the address you gave.');
  if (notification) return;
  const text = await res.text();
  if (!res.ok) throw new HttpError(res.status, `The server answered HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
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
      throw new Error('The server sent something that isn’t an MCP reply.');
    }
  }
  if (!msg) throw new Error('The server didn’t send an answer.');
  if (msg.error) throw new Error(msg.error.message ?? JSON.stringify(msg.error));
  return msg.result;
}

/** One request inside a session, starting (or restarting once) the session as needed. */
export async function mcpRequest(e: McpEndpoint, method: string, params: unknown): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const s = sessions.get(e.url) ?? { ready: false };
    sessions.set(e.url, s);
    try {
      if (!s.ready) {
        s.id = undefined;
        await rpc(e, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Chief', version: '1.0' } });
        await rpc(e, 'notifications/initialized', {}, true);
        s.ready = true;
      }
      return await rpc(e, method, params);
    } catch (err) {
      const expired = err instanceof HttpError && (err.status === 404 || err.status === 400) && s.ready;
      s.ready = false;
      if (expired && attempt === 0) continue;
      throw err;
    }
  }
}

export async function mcpListTools(e: McpEndpoint): Promise<any[]> {
  const out: any[] = [];
  let cursor: string | undefined;
  do {
    const r = await mcpRequest(e, 'tools/list', cursor ? { cursor } : {});
    out.push(...(r?.tools ?? []));
    cursor = r?.nextCursor ?? undefined;
  } while (cursor && out.length < 2000);
  return out;
}

export const mcpCallTool = (e: McpEndpoint, name: string, args: Record<string, unknown>) => mcpRequest(e, 'tools/call', { name, arguments: args });
export const forgetSession = (url: string) => sessions.delete(url);
