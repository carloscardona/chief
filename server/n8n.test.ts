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
let execStyle: '' | 'plain' | 'typed' = '';
const execCalls: any[] = [];
const created: any[] = [];
const updated: string[] = [];
const published: string[] = [];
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
    case 'create_workflow_from_code':
      created.push(a);
      return { workflowId: 'new1', name: a.name ?? 'Time webhook' };
    case 'update_workflow':
      updated.push(a.workflowId);
      return { success: true };
    case 'publish_workflow':
      published.push(a.workflowId);
      return { success: true };
    case 'test_workflow':
      return { executionId: 't1', status: 'success' };
    case 'list_credentials':
      return { data: [{ id: 'c1', name: 'Slack account', type: 'slackApi' }] };
    case 'update_credential_description':
      return { success: true };
    case 'get_workflow_details':
      if (a.workflowId === 'new1') return { workflow: { id: 'new1', name: 'Time webhook', active: published.includes('new1') } };
      return { workflow: { id: a.workflowId, active: true, nodes: [{ name: 'Webhook', type: 'n8n-nodes-base.webhook' }, { name: 'Slack', type: 'n8n-nodes-base.slack' }] }, triggerInfo: 'POST a JSON body with "text"' };
    case 'execute_workflow':
      if (a.executionMode !== 'production') return { executionId: null, status: 'error', error: 'wrong mode' };
      if (execStyle) {
        const inp = a.inputs;
        execCalls.push(inp);
        if (execStyle === 'plain' && inp && ('type' in inp || 'method' in (inp.webhookData ?? {}))) return { __mcpError: `Input validation error: Invalid arguments for tool execute_workflow: inputs: Unrecognized key(s) in object: '${'type' in inp ? 'type' : 'method'}'` };
        if (execStyle === 'typed' && inp && !('type' in inp)) return { __mcpError: 'Input validation error: inputs.type: Invalid discriminator value. Expected chat | form | webhook' };
        if (!inp?.webhookData) return { executionId: null, status: 'error', error: 'Trigger node "Webhook" requires inputs matching { webhookData: { headers?, query?, body? } }.' };
      }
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
    if (msg.method === 'tools/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const names = ['search_workflows', 'get_workflow_details', 'execute_workflow', 'create_workflow_from_code', 'update_workflow', 'publish_workflow', 'test_workflow', 'list_credentials', 'update_credential_description', 'create_agent', 'get_workflow_sdk_reference'];
      return void res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: names.map((name) => ({ name, description: name, inputSchema: { type: 'object' } })) } }));
    }
    const out = tool(msg.params?.name, msg.params?.arguments ?? {});
    const reply = {
      jsonrpc: '2.0',
      id: msg.id,
      result: out?.__mcpError ? { content: [{ type: 'text', text: out.__mcpError }], isError: true } : out ? { content: [{ type: 'text', text: JSON.stringify(out) }] } : { content: [{ type: 'text', text: 'unknown tool' }], isError: true },
    };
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

// ---- input shapes: n8n 2.48 (no type, no method) and the documented one (with type)
execStyle = 'plain';
const plainRun = await n8n.runWorkflow(found, { workflow: 'w1' });
t('a webhook run with no input is retried with empty webhookData', plainRun.status === 'success' && execCalls.length === 2 && JSON.stringify(execCalls[1]) === '{"webhookData":{}}', execCalls);
execCalls.length = 0;
const bodyRun = await n8n.runWorkflow(found, { workflow: 'w1', body: { text: 'hi' } });
t('the plain shape is sent: no type, no method', bodyRun.status === 'success' && execCalls.length === 1 && !('type' in execCalls[0]) && !('method' in execCalls[0].webhookData), execCalls);
execStyle = 'typed';
execCalls.length = 0;
const typedRun = await n8n.runWorkflow(found, { workflow: 'w1', body: { text: 'hi' } });
t('an n8n that wants `type` gets it after its error', typedRun.status === 'success' && execCalls.at(-1)?.type === 'webhook', execCalls);
execStyle = 'plain';
execCalls.length = 0;
const backRun = await n8n.runWorkflow(found, { workflow: 'w1', body: { text: 'hi' } });
t('and back again if it complains about `type`', backRun.status === 'success' && !('type' in (execCalls.at(-1) ?? {})), execCalls);
execStyle = '';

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

// ---- the agents' n8n proxy (building and fixing)
const { proxyRpc } = await import('./n8nproxy.ts');
const { decide } = await import('./approvals.ts');
const agent: any = { id: 'ag_builder', role: 'worker', name: 'n8n builder', n8n: true, projectId: undefined, activity: '' };
const plain: any = { ...agent, id: 'ag_plain', n8n: false };
const rpc = (a: any, method: string, params?: any) => proxyRpc(a, { jsonrpc: '2.0', id: 1, method, params }) as Promise<any>;
const callP = (a: any, name: string, args: any) => rpc(a, 'tools/call', { name, arguments: args }).then((r) => r.result);
const pending = () => state.approvals.filter((x) => x.status === 'pending');
const answerNext = async (d: 'approve' | 'deny') => {
  for (let i = 0; i < 100 && !pending().length; i++) await sleep(10);
  const a = pending()[0];
  if (a) decide(a.id, d);
  return a;
};

let off = await callP(agent, 'list_credentials', {});
t('with building off, the proxy refuses', off.isError && /switched off/.test(off.content[0].text));
n8n.setBuild(true);
const listed = (await rpc(agent, 'tools/list')).result.tools.map((x: any) => x.name);
t('tools/list leaves out credential changes and agent tools', listed.includes('create_workflow_from_code') && !listed.includes('update_credential_description') && !listed.includes('create_agent'), listed);
t('an agent without n8n access gets no tools', (await rpc(plain, 'tools/list')).result.tools.length === 0);
const creds = await callP(agent, 'list_credentials', {});
t('reading tools pass straight through', !creds.isError && creds.content[0].text.includes('Slack account'));
const blocked = await callP(agent, 'update_credential_description', { credentialId: 'c1', description: 'x' });
t('credential changes are blocked', blocked.isError && created.length === 0);
const made = await callP(agent, 'create_workflow_from_code', { code: 'workflow(...)', name: 'Time webhook' });
t('creating a workflow needs no OK, and is recorded as built by Chief', !made.isError && n8n.isBuilt('new1') && pending().length === 0);
await callP(agent, 'update_workflow', { workflowId: 'new1', operations: [{ op: 'x' }] });
t('editing an unpublished workflow Chief built needs no OK', updated.includes('new1') && pending().length === 0);
const upd = callP(agent, 'update_workflow', { workflowId: 'w1', operations: [{ op: 'a' }, { op: 'b' }] });
const ap1 = await answerNext('deny');
const updR = await upd;
t('editing one of Carlos’s workflows asks first; declined means not changed', ap1?.summary === 'Change n8n workflow “Post to Slack” (2 edits)' && updR.isError && !updated.includes('w1'), ap1?.summary);
const pub = callP(agent, 'publish_workflow', { workflowId: 'new1' });
const ap2 = await answerNext('approve');
await pub;
t('publishing asks first, and runs after Approve', ap2?.tool === 'n8n-build:publish_workflow' && published.includes('new1'), ap2?.summary);
try {
  const tst = callP(agent, 'test_workflow', { workflowId: 'new1', pinData: {} });
  const ap3 = await answerNext('approve');
  t('a test run asks first', ap3?.summary.startsWith('Test-run') ?? false, ap3?.summary);
  await tst;
} catch (e: any) {
  t('a test run asks first', false, e.message);
}
const upd2 = callP(agent, 'update_workflow', { workflowId: 'new1', operations: [{ op: 'y' }] });
const ap4 = await answerNext('approve');
await upd2;
t('once Chief’s workflow is published, edits ask too', !!ap4 && ap4.summary.startsWith('Change'), ap4?.summary);
const always = callP(agent, 'publish_workflow', { workflowId: 'new1' });
const ap5 = await (async () => {
  for (let i = 0; i < 100 && !pending().length; i++) await sleep(10);
  return pending()[0];
})();
let refused = false;
try {
  decide(ap5.id, 'approve', true);
} catch {
  refused = true;
}
decide(ap5.id, 'deny');
await always;
t('“always allow” is refused for building steps', refused);

n8n.removeN8n();
t('disconnecting n8n keeps the events part', !state.n8n.configured && state.n8n.events.configured);

server.close();
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
