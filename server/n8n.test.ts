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
      return {
        workflow: {
          id: a.workflowId,
          active: true,
          nodes: [
            { name: 'Webhook', type: 'n8n-nodes-base.webhook' },
            { name: 'Slack', type: 'n8n-nodes-base.slack' },
          ],
        },
        triggerInfo: 'POST a JSON body with "text"',
      };
    case 'execute_workflow':
      if (a.executionMode !== 'production') return { executionId: null, status: 'error', error: 'wrong mode' };
      if (execStyle) {
        const inp = a.inputs;
        execCalls.push(inp);
        if (execStyle === 'plain' && inp && ('type' in inp || 'method' in (inp.webhookData ?? {})))
          return { __mcpError: `Input validation error: Invalid arguments for tool execute_workflow: inputs: Unrecognized key(s) in object: '${'type' in inp ? 'type' : 'method'}'` };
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
      const names = [
        'search_workflows',
        'get_workflow_details',
        'execute_workflow',
        'create_workflow_from_code',
        'update_workflow',
        'publish_workflow',
        'test_workflow',
        'list_credentials',
        'update_credential_description',
        'create_agent',
        'get_workflow_sdk_reference',
      ];
      return void res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: names.map((name) => ({ name, description: name, inputSchema: { type: 'object' } })) } }));
    }
    const out = tool(msg.params?.name, msg.params?.arguments ?? {});
    const reply = {
      jsonrpc: '2.0',
      id: msg.id,
      result: out?.__mcpError
        ? { content: [{ type: 'text', text: out.__mcpError }], isError: true }
        : out
          ? { content: [{ type: 'text', text: JSON.stringify(out) }] }
          : { content: [{ type: 'text', text: 'unknown tool' }], isError: true },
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
t('address is cleaned up', state.n8n.instances[0]?.url === base, state.n8n.instances[0]?.url);
t('token never in state', !JSON.stringify(state).includes(TOKEN));
t('config file is private', (fs.statSync(path.join(process.env.CHIEF_HOME!, 'n8n.json')).mode & 0o777) === 0o600);
t(
  'new workflows ask first',
  state.n8n.workflows.every((w) => w.mode === 'ask'),
);

// ---- modes
n8n.setMode('w2', 'off');
const forPM = await n8n.workflowsForPM();
t(
  'Off workflows are hidden from Chief',
  forPM.length === 1 && forPM[0].name === 'Post to Slack',
  forPM.map((w) => w.name),
);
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
const again = await n8n.listWorkflows('local', true);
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
t('events the user unticked are not queued', state.n8nOutbox.filter((x) => x.event === 'limit').length === 1);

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
n8n.setBuild('local', true);
const listed = (await rpc(agent, 'tools/list')).result.tools.map((x: any) => x.name);
t(
  'tools/list leaves out credential changes and agent tools',
  listed.includes('create_workflow_from_code') && !listed.includes('update_credential_description') && !listed.includes('create_agent'),
  listed,
);
t('an agent without n8n access gets no tools', (await rpc(plain, 'tools/list')).result.tools.length === 0);
const creds = await callP(agent, 'list_credentials', {});
t('reading tools pass straight through', !creds.isError && creds.content[0].text.includes('Slack account'));
const blocked = await callP(agent, 'update_credential_description', { credentialId: 'c1', description: 'x' });
t('credential changes are blocked', blocked.isError && created.length === 0);
const made = await callP(agent, 'create_workflow_from_code', { code: 'workflow(...)', name: 'Time webhook' });
t('creating a workflow needs no OK, and is recorded as built by Chief', !made.isError && n8n.isBuilt('local', 'new1') && pending().length === 0);
await callP(agent, 'update_workflow', { workflowId: 'new1', operations: [{ op: 'x' }] });
t('editing an unpublished workflow Chief built needs no OK', updated.includes('new1') && pending().length === 0);
const upd = callP(agent, 'update_workflow', { workflowId: 'w1', operations: [{ op: 'a' }, { op: 'b' }] });
const ap1 = await answerNext('deny');
const updR = await upd;
t(
  'editing one of the user’s workflows asks first; declined means not changed',
  ap1?.summary === 'Change n8n workflow “Post to Slack” (2 edits)' && updR.isError && !updated.includes('w1'),
  ap1?.summary,
);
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

// ================================================================ a second n8n: cloud
process.env.CHIEF_N8N_TEST_HTTP = '1';
const cloudCalls: { name: string; args: any }[] = [];
const cloudCreated: any[] = [];
const cloudWorkflows = [
  { id: 'w1', name: 'Lead intake', description: 'Adds a lead to the CRM', active: true, availableInMCP: true },
  { id: 'c2', name: 'Post to Slack', description: 'Cloud copy', active: true, availableInMCP: true },
];
const cloudTool = (name: string, a: any) => {
  cloudCalls.push({ name, args: a });
  switch (name) {
    case 'search_workflows':
      return { data: cloudWorkflows };
    case 'get_workflow_details':
      return { workflow: { id: a.workflowId, name: cloudWorkflows.find((w) => w.id === a.workflowId)?.name ?? 'Cloud draft', active: a.workflowId !== 'cnew' }, triggerInfo: 'Webhook' };
    case 'execute_workflow':
      return { executionId: 'ce1', status: 'started' };
    case 'get_workflow_execution':
      return {
        execution: { id: 'ce1', status: 'success', stoppedAt: new Date().toISOString() },
        data: { resultData: { lastNodeExecuted: 'Done', runData: { Done: [{ data: { main: [[{ json: { from: 'cloud' } }]] } }] } } },
      };
    case 'create_workflow_from_code':
      cloudCreated.push(a);
      return { workflowId: 'cnew', name: a.name };
    case 'list_credentials':
      return { data: [{ id: 'cc1', name: 'Cloud Gmail', type: 'gmailOAuth2' }] };
    case 'search_workflow_executions':
      return { data: [{ id: 'cx9', workflowId: 'w1', status: 'error', startedAt: new Date().toISOString() }] };
  }
  return null;
};
const CLOUD_TOKEN = 'cloud-token';
const cloud = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    if (req.url !== '/mcp-server/http') return void res.writeHead(404).end();
    if (req.headers.authorization !== `Bearer ${CLOUD_TOKEN}`) return void res.writeHead(401).end();
    const msg = JSON.parse(raw);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'cloud-s' });
    if (msg.id === undefined) return void res.end();
    if (msg.method === 'initialize') return void res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } }));
    if (msg.method === 'tools/list')
      return void res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { tools: ['search_workflows', 'list_credentials', 'create_workflow_from_code', 'execute_workflow'].map((name) => ({ name, inputSchema: { type: 'object' } })) },
        }),
      );
    const out = cloudTool(msg.params?.name, msg.params?.arguments ?? {});
    res.end(
      JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: out ? { content: [{ type: 'text', text: JSON.stringify(out) }] } : { content: [{ type: 'text', text: 'unknown tool' }], isError: true } }),
    );
  });
});
await new Promise<void>((r) => cloud.listen(0, '127.0.0.1', r));
const cloudBase = `http://127.0.0.1:${(cloud.address() as any).port}`;

process.env.CHIEF_N8N_TEST_HTTP = '';
let msg = '';
try {
  await n8n.saveN8n({ instance: 'cloud', url: cloudBase, token: CLOUD_TOKEN });
} catch (e: any) {
  msg = e.message;
}
t('cloud: a plain http address is refused', /must start with https/.test(msg), msg);
process.env.CHIEF_N8N_TEST_HTTP = '1';
try {
  await n8n.saveN8n({ instance: 'cloud', url: base, token: TOKEN });
  msg = '';
} catch (e: any) {
  msg = e.message;
}
t('cloud: the local address can’t be connected twice', /already connected as the local/.test(msg), msg);
const rc = await n8n.saveN8n({ instance: 'cloud', url: cloudBase, token: CLOUD_TOKEN });
t(
  'cloud: connects next to local',
  rc.workflows === 2 && state.n8n.instances.map((i) => i.slot).join() === 'local,cloud',
  state.n8n.instances.map((i) => i.slot),
);
t('cloud: token never in state', !JSON.stringify(state).includes(CLOUD_TOKEN));
t('both: workflows carry their instance and ref', state.n8n.workflows.some((w) => w.ref === 'local:w1') && state.n8n.workflows.some((w) => w.ref === 'cloud:w1' && w.name === 'Lead intake'));

// Same id on both: refs keep them apart, and modes are per instance.
t(
  'both: cloud:w1 starts as Asks first though local:w1 runs without asking',
  state.n8n.workflows.find((w) => w.ref === 'cloud:w1')?.mode === 'ask' && state.n8n.workflows.find((w) => w.ref === 'local:w1')?.mode === 'auto',
);
n8n.setMode('cloud:c2', 'auto');
t('both: a mode set by ref changes only that one', state.n8n.workflows.find((w) => w.ref === 'cloud:c2')?.mode === 'auto' && state.n8n.workflows.find((w) => w.ref === 'local:w1')?.mode === 'auto');
msg = '';
try {
  n8n.setMode('w1', 'off');
} catch (e: any) {
  msg = e.message;
}
t('both: a plain id is ambiguous for modes', /Say which n8n/.test(msg), msg);

// Same name on both: a name alone is ambiguous; a tag or ref picks one.
msg = '';
try {
  await n8n.findWorkflow('Post to Slack');
} catch (e: any) {
  msg = e.message;
}
t('both: a name on both instances must say which', /on both instances/.test(msg) && /\(local\)/.test(msg), msg);
const pickedCloud = await n8n.findWorkflow('Post to Slack (cloud)');
t('both: "(cloud)" picks the cloud one', pickedCloud.ref === 'cloud:c2', pickedCloud.ref);
const byRef = await n8n.findWorkflow('cloud:w1');
t('both: a ref picks exactly', byRef.name === 'Lead intake' && byRef.instance === 'cloud');
const forPM2 = await n8n.workflowsForPM();
t(
  'both: Chief sees names tagged with their instance',
  forPM2.some((w) => w.name === 'Lead intake (cloud)') && forPM2.some((w) => w.name === 'Post to Slack (local)'),
  forPM2.map((w) => w.name),
);

// Runs go to the right n8n.
const before = cloudCalls.length;
const cloudRun = await n8n.runWorkflow(byRef, { workflow: 'cloud:w1', body: { lead: 'Alex' } });
t(
  'both: a cloud run goes to the cloud n8n',
  cloudRun.status === 'success' && /cloud/.test(cloudRun.output ?? '') && cloudCalls.slice(before).some((c) => c.name === 'execute_workflow' && c.args.workflowId === 'w1'),
  cloudRun,
);
const localRun = await n8n.runWorkflow(found, { workflow: 'local:w1', body: { text: 'hi' } });
t('both: a local run still goes to the local n8n', localRun.status === 'success' && /123.45/.test(localRun.output ?? ''));

// Building: each agent reaches only its own instance.
agent.n8n = 'local';
const cloudAgent: any = { id: 'ag_cloud', role: 'worker', name: 'Cloud builder', n8n: 'cloud', activity: '' };
let cl = await callP(cloudAgent, 'list_credentials', {});
t('cloud building off: the cloud agent is refused', cl.isError && /cloud n8n is switched off/.test(cl.content[0].text), cl.content[0].text);
n8n.setBuild('cloud', true);
cl = await callP(cloudAgent, 'list_credentials', {});
t('cloud agent sees cloud credentials only', !cl.isError && /Cloud Gmail/.test(cl.content[0].text) && !/Slack account/.test(cl.content[0].text));
const lc = await callP(agent, 'list_credentials', {});
t('the local agent still sees local credentials', /Slack account/.test(lc.content[0].text) && !/Cloud Gmail/.test(lc.content[0].text));
const legacy = await callP({ ...agent, id: 'ag_legacy', n8n: true }, 'list_credentials', {});
t('an old agent (n8n: true) with building on both is refused', legacy.isError, legacy.content?.[0]?.text);
await callP(cloudAgent, 'create_workflow_from_code', { code: 'x', name: 'Cloud draft' });
t('a workflow built on cloud is recorded on cloud only', n8n.isBuilt('cloud', 'cnew') && !n8n.isBuilt('local', 'cnew') && cloudCreated.length === 1 && created.length === 1);
const cpub = callP(cloudAgent, 'publish_workflow', { workflowId: 'cnew' });
const apc = await answerNext('deny');
await cpub;
t('approvals name the instance when both are connected', /\(cloud\)/.test(apc?.summary ?? ''), apc?.summary);

// Failures are labelled with their instance.
await n8n.refreshFailures('cloud');
const fl = n8n.recentFailures(0);
t(
  'failed runs say which n8n',
  fl.some((f) => f.instance === 'cloud' && f.ref === 'cloud:w1' && f.name === 'Lead intake'),
  fl,
);

// spawn_agent picks the instance.
const { callTool } = await import('./tools.ts');
state.health.claude = { installed: true, loggedIn: true, version: 'test', detail: 'Signed in' };
const spawn = async (n8nArg: unknown) => {
  try {
    return JSON.parse(await callTool('spawn_agent', { name: 'Builder', prompt: 'x', why_model: 't', provider: 'claude', n8n: n8nArg }));
  } catch (e: any) {
    return { error: e.message };
  }
};
const both = await spawn(true);
t('spawn: n8n: true with building on both asks which', /both the local and the cloud/.test(both.error ?? ''), both);
const sc = await spawn('cloud');
t('spawn: n8n: "cloud" gives the agent the cloud', sc.n8n === 'cloud' && state.agents.find((a) => a.id === sc.agent_id)?.n8n === 'cloud', sc);
for (const odd of ['none', 'no', null, 'yes please']) {
  const r = await spawn(odd);
  t(`spawn: n8n: ${JSON.stringify(odd)} starts the job without n8n`, !!r.agent_id && !r.n8n && !state.agents.find((a) => a.id === r.agent_id)?.n8n, r);
}
n8n.setBuild('cloud', false);
const off2 = await spawn('cloud');
t('spawn: refused when building is off there', /switched off for the cloud/.test(off2.error ?? ''), off2);

// Disconnecting one keeps the other.
n8n.removeN8n('cloud');
t('disconnecting cloud keeps local', state.n8n.instances.map((i) => i.slot).join() === 'local' && state.n8n.workflows.every((w) => w.instance === 'local'));
cloud.close();

// ---- migration of a one-instance config file
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-n8n-mig-'));
fs.writeFileSync(
  path.join(tmp, 'old-local.json'),
  JSON.stringify({
    url: 'http://localhost:5678',
    token: 'tk',
    modes: { a1: 'auto' },
    build: true,
    built: [{ id: 'b1', name: 'B', at: 1, agentId: 'x' }],
    eventsUrl: 'https://n8n.example/webhook/x',
    eventsSecret: 'chief_evt_s',
  }),
);
const m1 = n8n.readConfig(path.join(tmp, 'old-local.json'));
t(
  'migration: an old local file becomes the local instance, nothing lost',
  m1.migrated &&
    m1.config.instances.local?.modes.a1 === 'auto' &&
    m1.config.instances.local?.build === true &&
    m1.config.instances.local?.built?.[0].id === 'b1' &&
    m1.config.eventsSecret === 'chief_evt_s' &&
    !m1.config.instances.cloud,
  m1.config,
);
fs.writeFileSync(path.join(tmp, 'old-cloud.json'), JSON.stringify({ url: 'https://me.app.n8n.cloud', token: 'tk', modes: {} }));
const m2 = n8n.readConfig(path.join(tmp, 'old-cloud.json'));
t('migration: an old https file becomes the cloud instance', !!m2.config.instances.cloud && !m2.config.instances.local);
fs.writeFileSync(path.join(tmp, 'events-only.json'), JSON.stringify({ url: '', token: '', modes: {}, eventsUrl: 'https://n8n.example/webhook/x' }));
const m3 = n8n.readConfig(path.join(tmp, 'events-only.json'));
t('migration: an events-only file keeps events, no instance', !Object.keys(m3.config.instances).length && m3.config.eventsUrl === 'https://n8n.example/webhook/x');

n8n.removeN8n('local');
t('disconnecting n8n keeps the events part', !state.n8n.configured && state.n8n.events.configured);

server.close();
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
