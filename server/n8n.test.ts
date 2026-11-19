// Run with: npx tsx server/n8n.test.ts
// Chief ↔ n8n against a fake n8n MCP server and a fake Webhook node.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-n8n-test-'));
process.env.CHIEF_N8N_POLL_MS = '30';
process.env.CHIEF_WEBHOOK_RETRY_MS = '100,100,100';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Wait (up to 5 s) until a queued event of this kind is no longer pending, retrying due ones. */
async function settled(event: string) {
  for (let i = 0; i < 100; i++) {
    const d = state.n8nOutbox.filter((x) => x.event === event).at(-1);
    if (d && d.status !== 'pending') return d;
    await n8n.deliver();
    await sleep(50);
  }
}

// ---- fake n8n: MCP at /mcp-server/http, a Webhook node at /webhook/chief
const TOKEN = 'good-token';
const sessions = new Set<string>();
let polls = 0;
let sse = false;
const hits: { headers: http.IncomingHttpHeaders; body: any }[] = [];
let webhookReplies: number[] = [];
const workflows = [
  { id: 'w1', name: 'Post to Slack', description: 'Posts a message to #general', active: true, availableInMCP: true },
  { id: 'w2', name: 'Add CRM row', description: null, active: false, availableInMCP: true },
  { id: 'w3', name: 'Secret thing', active: true, availableInMCP: false },
];
const tool = (name: string, a: any) => {
  switch (name) {
    case 'search_workflows':
      return { data: workflows, count: workflows.length };
    case 'get_workflow_details':
      return { workflow: { id: a.workflowId, active: true, nodes: [{ name: 'Webhook', type: 'n8n-nodes-base.webhook' }, { name: 'Slack', type: 'n8n-nodes-base.slack' }] }, triggerInfo: 'POST a JSON body with "text"' };
    case 'execute_workflow':
      if (a.executionMode !== 'production') return { executionId: null, status: 'error', error: 'wrong mode' };
      if (a.workflowId === 'w1' && a.inputs?.webhookData?.body?.text === 'fail') return { executionId: null, status: 'error', error: 'Workflow has multiple triggers' };
      polls = 0;
      return { executionId: 'e1', status: 'started' };
    case 'get_workflow_execution':
      polls++;
      if (polls < 3) return { execution: { id: 'e1', status: 'running', stoppedAt: null } };
      return {
        execution: { id: 'e1', status: 'success', stoppedAt: new Date().toISOString() },
        data: { resultData: { lastNodeExecuted: 'Slack', runData: { Slack: [{ data: { main: [[{ json: { ok: true, ts: '123.45' } }]] } }] } } },
      };
  }
  return null;
};
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    if (req.url === '/webhook/chief') {
      hits.push({ headers: req.headers, body: JSON.parse(raw) });
      res.writeHead(webhookReplies.shift() ?? 200).end('{}');
      return;
    }
    if (req.url !== '/mcp-server/http') return void res.writeHead(404).end();
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401).end('{"message":"Unauthorized"}');
    const msg = JSON.parse(raw);
    const sid = req.headers['mcp-session-id'] as string | undefined;
    if (msg.method === 'initialize') {
      const s = `s${Math.random().toString(36).slice(2)}`;
      sessions.add(s);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': s });
      return void res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'n8n' } } }));
    }
    if (!sid || !sessions.has(sid)) return void res.writeHead(404).end('{"error":"session not found"}');
    if (msg.id === undefined) return void res.writeHead(202).end();
    const out = tool(msg.params?.name, msg.params?.arguments ?? {});
    const reply = { jsonrpc: '2.0', id: msg.id, result: out ? { content: [{ type: 'text', text: JSON.stringify(out) }] } : { content: [{ type: 'text', text: 'unknown tool' }], isError: true } };
    if (sse) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(`event: message\ndata: ${JSON.stringify(reply)}\n\n`);
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply));
    }
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;

const { state } = await import('./store.ts');
const n8n = await import('./n8n.ts');

// ---- connecting
try {
  await n8n.saveN8n({ url: base, token: 'wrong' });
  t('wrong token is refused', false);
} catch (e: any) {
  t('wrong token is refused', /access token/.test(e.message), e.message);
}
t('nothing saved after a failed connect', !state.n8n.configured);
try {
  await n8n.saveN8n({ url: 'http://example.com:5678', token: TOKEN });
  t('plain http to the internet is refused', false);
} catch (e: any) {
  t('plain http to the internet is refused', /https/.test(e.message), e.message);
}
const r = await n8n.saveN8n({ url: `${base}/mcp-server/http`, token: TOKEN });
t('connects and lists only workflows available in MCP', r.workflows === 2 && state.n8n.workflows.length === 2, r);
t('address is cleaned up', state.n8n.url === base, state.n8n.url);
t('token never in state', !JSON.stringify(state).includes(TOKEN));
t('config file is private', (fs.statSync(path.join(process.env.CHIEF_HOME!, 'n8n.json')).mode & 0o777) === 0o600);
t('new workflows ask first', state.n8n.workflows.every((w) => w.mode === 'ask'));

// ---- modes
n8n.setMode('w2', 'off');
const forPM = await n8n.workflowsForPM();
t('Off workflows are hidden from Chief', forPM.length === 1 && forPM[0].name === 'Post to Slack', forPM.map((w) => w.name));
try {
  await n8n.findWorkflow('Add CRM row');
  t('Off workflow cannot be found to run', false);
} catch {
  t('Off workflow cannot be found to run', true);
}
n8n.setMode('w1', 'auto');
const found = await n8n.findWorkflow('post to slack');
t('finds by name, any case', found.id === 'w1' && found.mode === 'auto');

// ---- details and runs
const d = await n8n.workflowDetails('w1');
t('details give how to start it and the trigger', d.how_to_start?.includes('POST') && d.triggers?.[0].name === 'Webhook', d.triggers);
const run = await n8n.runWorkflow(found, { workflow: 'w1', trigger: 'Webhook', body: { text: 'hello' } });
t('a run is followed until it finishes', run.status === 'success' && run.execution_id === 'e1', run.status);
t('the output is the last node’s items', run.output?.includes('"ts": "123.45"') ?? false, run.output);
const bad = await n8n.runWorkflow(found, { workflow: 'w1', body: { text: 'fail' } });
t('n8n refusing to start it is an error result', bad.status === 'error' && /multiple triggers/.test(bad.error ?? ''), bad.error);

// ---- SSE replies and an expired session
sse = true;
sessions.clear();
const again = await n8n.listWorkflows(true);
t('SSE replies work, and an expired session is restarted', again.length === 2);
sse = false;

// ---- events
const ev = n8n.saveEvents({ url: `${base}/webhook/chief` });
t('a secret is made and shown once', !!ev.secret?.startsWith('chief_evt_'));
t('secret never in state', !JSON.stringify(state).includes(ev.secret!));
const again2 = n8n.saveEvents({ url: `${base}/webhook/chief` });
t('saving again keeps the secret (not shown)', !('secret' in again2));
await n8n.testEvents();
t('test event reaches the Webhook node with the secret', hits.at(-1)?.body.event === 'test' && hits.at(-1)?.headers['x-chief-secret'] === ev.secret);

n8n.emit('agent.finished', { title: 'Researcher finished' });
await sleep(150);
t('agent.finished is off by default', !hits.some((h) => h.body.event === 'agent.finished'));

n8n.emit('approval.waiting', { title: 'Chief needs your OK', text: 'Run: git push', path: '/?approvals', approval: { id: 'ap_1', summary: 'Run: git push' } });
await settled('approval.waiting');
const h = hits.find((x) => x.body.event === 'approval.waiting');
t('approval.waiting is sent with its details', h?.body.approval?.id === 'ap_1' && h?.body.text === 'Run: git push', h?.body);

webhookReplies = [500, 200];
n8n.emit('limit', { title: 'Claude usage limit reached' });
await settled('limit');
const limits = hits.filter((x) => x.body.event === 'limit');
const limitD = state.n8nOutbox.find((x) => x.event === 'limit');
t('a 5xx is retried and then sent', limits.length === 2 && limitD?.status === 'sent', { tries: limits.length, status: limitD?.status });

webhookReplies = [401];
n8n.emit('reminder', { title: 'Reminder: call mom' });
await settled('reminder');
const rem = state.n8nOutbox.find((x) => x.event === 'reminder');
t('a 4xx is not retried and shows as failed', rem?.status === 'failed' && state.n8n.events.failed === 1, rem?.status);

n8n.saveEvents({ on: ['checkin'] });
n8n.emit('limit', { title: 'Codex usage limit reached' });
t('events Carlos unticked are not queued', state.n8nOutbox.filter((x) => x.event === 'limit').length === 1);

n8n.removeN8n();
t('disconnecting n8n keeps the events part', !state.n8n.configured && state.n8n.events.configured);

server.close();
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
