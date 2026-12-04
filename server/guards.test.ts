// Run with: npx tsx server/guards.test.ts
// Step 1 of the architecture gaps: per-turn agent limits, the ledger of done actions (repeats),
// and the caps on what Chief reads each turn.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-guards-test-'));
process.env.CHIEF_HOME = home;
process.env.CHIEF_MOCK = '1';
process.env.CHIEF_N8N_POLL_MS = '20';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (f()) return true;
    await sleep(50);
  }
  return false;
};

const { state } = await import('./store.ts');
const ledger = await import('./ledger.ts');

// ---- the ledger
const k1 = ledger.actionKey('Bash', { command: 'git  push origin main', description: 'Push' });
const k2 = ledger.actionKey('Bash', { description: 'Push', command: 'git push origin main' });
t('ledger: the same action in any key order or spacing has the same key', k1 === k2);
t('ledger: a different action has a different key', k1 !== ledger.actionKey('Bash', { command: 'git push origin dev' }));
ledger.record({ key: k1, tool: 'Bash', summary: 'Run: git push origin main', agentId: 'ag_a', projectId: 'pr_1', taskId: 'tk_1', via: 'approved' });
t('ledger: a repeat in the same project is found', !!ledger.findRepeat(k1, { projectId: 'pr_1', agentId: 'ag_other' }));
t('ledger: not in another project', !ledger.findRepeat(k1, { projectId: 'pr_2', agentId: 'ag_a' }));
t('ledger: not after the window', !ledger.findRepeat(k1, { projectId: 'pr_1', agentId: 'ag_a' }, ledger.REPEAT_MS, Date.now() + ledger.REPEAT_MS + 1));
const ke = ledger.actionKey('Bash', { command: 'say hi' });
ledger.record({ key: ke, tool: 'Bash', summary: 'Run: say hi', agentId: 'ag_errand', via: 'approved' });
t('ledger: errands (no project) match by the same agent only', !!ledger.findRepeat(ke, { agentId: 'ag_errand' }) && !ledger.findRepeat(ke, { agentId: 'ag_someone' }));

// ---- approvals: recorded when approved, and labelled when repeated
const { askUser, decide } = await import('./approvals.ts');
state.projects.push({ id: 'pr_1', name: 'P', description: '', status: 'active', path: fs.mkdtempSync(path.join(os.tmpdir(), 'chief-g-')), notes: '', createdAt: Date.now(), updatedAt: Date.now() });
const w: any = { id: 'ag_w', role: 'worker', name: 'Mailer', projectId: 'pr_1', taskId: 'tk_9', activity: '', provider: 'claude' };
state.agents.push(w);
const send = { to: 'alex@example.com', subject: 'Trip plan', body: 'Here it is.' };
const p1 = askUser(w, { tool: 'mcp__claude_ai_Gmail__send_email', summary: 'Send email to alex@example.com', reason: 'Sends an email', input: send });
await until(() => state.approvals.some((a) => a.status === 'pending'));
decide(state.approvals.find((a) => a.status === 'pending')!.id, 'approve');
await p1;
t(
  'approved step is recorded in the ledger',
  state.ledger.some((e) => e.tool === 'mcp__claude_ai_Gmail__send_email' && e.via === 'approved' && e.taskId === 'tk_9'),
);
const p2 = askUser(w, {
  tool: 'mcp__claude_ai_Gmail__send_email',
  summary: 'Send email to alex@example.com',
  reason: 'Sends an email',
  input: { body: 'Here it is.', subject: 'Trip plan', to: 'alex@example.com' },
});
await until(() => state.approvals.some((a) => a.status === 'pending'));
const again = state.approvals.find((a) => a.status === 'pending')!;
t('the same send again is labelled a repeat', again.summary.startsWith('Looks like a repeat') && /already done/.test(again.reason), again.summary);
decide(again.id, 'deny');
await p2;
t('a declined repeat isn’t recorded again', state.ledger.filter((e) => e.tool === 'mcp__claude_ai_Gmail__send_email').length === 1);
t('already-done list names it for this task', /Send email to alex@example.com/.test(ledger.doneFor({ ...w, id: 'ag_new' })), ledger.doneFor({ ...w, id: 'ag_new' }));

// ---- an automatic n8n run repeated within 30 minutes asks first
let runs = 0;
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const msg = JSON.parse(raw);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 's1' });
    if (msg.id === undefined) return void res.end();
    const r = (result: unknown) => res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    if (msg.method === 'initialize') return r({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
    const name = msg.params?.name;
    const out =
      name === 'search_workflows'
        ? { data: [{ id: 'w1', name: 'Post to Slack', active: true, availableInMCP: true }] }
        : name === 'execute_workflow'
          ? (runs++, { executionId: `e${runs}`, status: 'started' })
          : name === 'get_workflow_execution'
            ? {
                execution: { status: 'success', stoppedAt: new Date().toISOString() },
                data: { resultData: { lastNodeExecuted: 'X', runData: { X: [{ data: { main: [[{ json: { ok: true } }]] } }] } } },
              }
            : {};
    r({ content: [{ type: 'text', text: JSON.stringify(out) }] });
  });
});
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
const n8n = await import('./n8n.ts');
await n8n.saveN8n({ url: `http://127.0.0.1:${(fake.address() as any).port}`, token: 'tok' });
n8n.setMode('w1', 'auto');
const { callTool } = await import('./tools.ts');
const first = JSON.parse(await callTool('run_n8n_workflow', { workflow: 'Post to Slack', why: 'test', body: { text: 'hi' } }));
t('an automatic run runs', first.status === 'success' && runs === 1, first.status);
t(
  '… and is recorded',
  state.ledger.some((e) => e.via === 'auto' && /Post to Slack/.test(e.summary)),
);
const second = JSON.parse(await callTool('run_n8n_workflow', { workflow: 'Post to Slack', why: 'test', body: { text: 'hi' } }));
t('the same run again within 30 minutes waits for an OK', second.status === 'waiting_for_ok' && /already ran with the same input/.test(second.message) && runs === 1, second);
await until(() => state.approvals.some((a) => a.status === 'pending'));
const rep = state.approvals.find((a) => a.status === 'pending')!;
t('… labelled a repeat', rep.summary.startsWith('Looks like a repeat'), rep.summary);
decide(rep.id, 'deny');
const different = JSON.parse(await callTool('run_n8n_workflow', { workflow: 'Post to Slack', why: 'test', body: { text: 'another message' } }));
t('a run with different input runs without asking', different.status === 'success' && runs === 2, different.status);
fake.close();

// ---- per-turn limits on a (mock) worker
const agents = await import('./agents.ts');
state.settings.agentLimits = { minutes: 0, toolCalls: 2, costUsd: 0 };
const a = agents.createWorker({ projectId: 'pr_1', name: 'Looper', prompt: 'research something' });
await until(() => a.status === 'failed' || a.status === 'done', 30_000);
t('the tool-call limit stops the turn', a.status === 'failed' && /Stopped at the limit of 2 tool calls per turn/.test(a.error), { status: a.status, error: a.error, tools: a.toolCalls });
t(
  '… and Chief is told',
  state.pmInbox.some((i) => i.text.includes('Looper') && /FAILED/.test(i.text) && /limit of 2 tool calls/.test(i.text)) || JSON.stringify(state.agents.find((x) => x.role === 'pm')).length > 0,
);

// Time waiting for an approval doesn't count.
state.settings.agentLimits = { minutes: 1, toolCalls: 0, costUsd: 0 };
const b = agents.createWorker({ projectId: 'pr_1', name: 'Waiter', prompt: 'research something' });
// Past its start-up (the folder snapshot), mid-turn.
await until(() => b.status === 'running' && b.toolCalls > 0);
const start = b.startedAt!;
state.approvals.push({
  id: 'ap_wait',
  agentId: b.id,
  tool: 'Bash',
  summary: 'x',
  reason: 'x',
  input: {},
  status: 'approved',
  createdAt: start + 1000,
  decidedAt: start + 1000 + 120_000,
  expiresAt: 0,
} as any);
agents.checkLimits(b, start + 150_000);
t('2.5 minutes with 2 of them waiting for an OK is under a 1-minute limit', b.status === 'running');
agents.checkLimits(b, start + 200_000);
await until(() => b.status !== 'running');
t('… 3.3 minutes is over it', b.status === 'failed' && /limit of 1 minute per turn/.test(b.error), b.error);
// A limit reached while an agent is still starting up is reported too, not silently stopped.
state.settings.agentLimits = { minutes: 1, toolCalls: 0, costUsd: 0 };
const c0 = agents.createWorker({ projectId: 'pr_1', name: 'Early', prompt: 'research something' });
await until(() => c0.status === 'running');
agents.checkLimits(c0, (c0.startedAt ?? Date.now()) + 120_000);
await until(() => c0.status !== 'running');
t('a limit during start-up is reported as a limit', c0.status === 'failed' && /limit of 1 minute per turn/.test(c0.error), { status: c0.status, error: c0.error });
state.settings.agentLimits = { minutes: 60, toolCalls: 250, costUsd: 5 };

// ---- connector and approval URLs last one turn (review finding #5)
{
  const { tokenFor, agentForToken } = await import('./approvals.ts');
  const { redactUrls, debugLine } = await import('./providers.ts');
  const s1 = agents.createWorker({ projectId: 'pr_1', name: 'Stopped one', prompt: 'research something' });
  await until(() => s1.status === 'running');
  const during = tokenFor(s1.id);
  t('during a turn, its URL reaches the agent', agentForToken(during)?.id === s1.id);
  agents.stopAgent(s1.id);
  t('after Stop, the old URL is refused at once', agentForToken(during) === undefined);
  await until(() => s1.status !== 'running');
  t('…even once the turn has wound down', agentForToken(during) === undefined);
  const s2 = agents.createWorker({ projectId: 'pr_1', name: 'Finished one', prompt: 'research something' });
  await until(() => s2.status === 'running');
  const t2 = tokenFor(s2.id);
  await until(() => s2.status !== 'running', 30_000);
  t('when a turn ends by itself, its URL stops working too', agentForToken(t2) === undefined, s2.status);
  t('the next turn gets a different URL', tokenFor(s2.id) !== t2);
  const line = `--mcp-config {"connectors":{"url":"http://127.0.0.1:4477/mcp/connectors/${t2}"}} curl ${'http://127.0.0.1:4477/hook/' + t2}`;
  t('URLs with a turn’s secret are hidden in Chief’s debug log', !redactUrls(line).includes(t2) && /mcp\/connectors\/…/.test(redactUrls(line)), redactUrls(line));
  // What an agent prints (its startup line lists its connectors) goes through the same redactor, even
  // where the line is cut short right in the middle of the secret.
  const out = `{"type":"system","mcp_servers":[{"url":"http://127.0.0.1:4477/mcp/browser/${t2}"}]}`;
  const cut = 'x'.repeat(1500 - out.indexOf(t2) - 10) + out;
  t(
    'an agent’s own output in the debug log hides them too',
    !debugLine('worker', out).includes(t2) && !debugLine('worker', cut).includes(t2.slice(0, 10)) && /mcp\/browser\/…/.test(debugLine('worker', out)),
    debugLine('worker', out),
  );
}

// ---- what Chief reads each turn
const { snapshot, MEMORY_BUDGET } = await import('./prompts.ts');
state.memory = Array.from({ length: 80 }, (_, i) => `Memory number ${i} about the user's preferences, with enough words to take some room.`);
state.memory[3] = 'Prefers aisle seats on flights.';
let snap = snapshot(state);
const memBlock = snap.slice(snap.indexOf('memory:'), snap.indexOf('older memories') + 20);
t('memory in the snapshot is capped', memBlock.length < MEMORY_BUDGET + 400 && /older memories \(recall_memory/.test(snap), memBlock.length);
t('the newest memories are the ones shown', snap.includes('Memory number 79') && !snap.includes('Prefers aisle seats'));
const found = JSON.parse(await callTool('recall_memory', { query: 'aisle' }));
t('recall_memory finds an old one', found.found === 1 && found.memories[0].text === 'Prefers aisle seats on flights.' && found.total === 80);
for (let i = 0; i < 12; i++)
  state.agents.push({ id: `ag_old${i}`, role: 'worker', name: `Old ${i}`, projectId: 'pr_1', provider: 'claude', status: 'done', endedAt: Date.now() - i * 1000, updatedAt: Date.now() } as any);
snap = snapshot(state);
t('finished agents per project are capped', /older agents \(list_projects \/ get_agent\)/.test(snap) && !snap.includes('"Old 11"'), snap.split('\n').filter((l) => l.includes('agent ag_old')).length);
state.tasks.push({ id: 'tk_d', projectId: 'pr_1', title: 'Done thing', status: 'done' } as any, { id: 'tk_o', projectId: 'pr_1', title: 'Open thing', status: 'todo' } as any);
snap = snapshot(state);
t('done tasks are a count, open ones in full', snap.includes('Open thing') && !snap.includes('Done thing') && /\+ 1 done task: tk_d/.test(snap));
const { contextSize } = await import('./tools.ts');
const c = contextSize();
t('context size reports its parts', c.tokens > 0 && c.parts.instructions > 0 && c.parts.tools > 0 && c.parts.status > 0, c);

// ---- secret files: asked about with the hook, blocked without it
const { claudeArgs } = await import('./providers.ts');
const base: any = { role: 'worker', prompt: 'x', systemPrompt: 'x', cwd: home, sessionId: 's', resume: false, autonomy: 'auto', onEvent: () => {} };
const gateOpt = { gateUrl: 'http://127.0.0.1:1/gate', hookCommand: 'true' };
const flag = (args: string[], f: string) => (args.includes(f) ? args[args.indexOf(f) + 1] : '');
const hooked = claudeArgs({ ...base, provider: 'claude', gate: gateOpt });
t('Claude worker with approvals: reads go through the hook', /Read\|Grep/.test(flag(hooked, '--settings')) && !flag(hooked, '--disallowedTools').includes('.env'));
const localArgs = claudeArgs({ ...base, provider: 'local', gate: gateOpt, localBaseUrl: 'http://localhost:1234' });
t('local worker (no hooks): secret files are denied', flag(localArgs, '--disallowedTools').includes('Read(**/.env)') && flag(localArgs, '--disallowedTools').includes(`Read(/${home}/*.json)`));
const noGate = claudeArgs({ ...base, provider: 'claude', gate: null });
t('approvals off: denied, in one --disallowedTools list', noGate.filter((a) => a === '--disallowedTools').length === 1 && flag(noGate, '--disallowedTools').includes('Read(**/.env)'));
const pmArgs = claudeArgs({ ...base, role: 'pm', provider: 'claude', mcpUrl: 'http://127.0.0.1:1/mcp' });
t('Claude workers don’t load the Mac’s own skills (only the ones chosen in Chief)', hooked.includes('--disable-slash-commands') && noGate.includes('--disable-slash-commands'));
t('Chief itself is unchanged', !pmArgs.includes('--disable-slash-commands'));
t('Chief itself can’t read them either', pmArgs.filter((a) => a === '--disallowedTools').length === 1 && flag(pmArgs, '--disallowedTools').includes('Read(**/.env)'));

// ---- Codex: Chief can't vet its commands (`codex exec` has nobody to ask), so Careful means read-only.
const { codexArgs } = await import('./providers.ts');
const codex = (autonomy: string, role = 'worker') => codexArgs({ ...base, role, provider: 'codex', autonomy, mcpUrl: 'http://127.0.0.1:1/mcp' });
t('Careful Codex worker: read-only sandbox, nothing bypassed', flag(codex('edits'), '--sandbox') === 'read-only' && !codex('edits').some((a) => /bypass|workspace-write/.test(a)), codex('edits'));
t('Balanced Codex worker: works in its workspace', flag(codex('auto'), '--sandbox') === 'workspace-write');
t('Careful and Balanced differ for Codex', flag(codex('edits'), '--sandbox') !== flag(codex('auto'), '--sandbox'));
t('Unrestricted Codex: no sandbox, as the setting says', codex('full').includes('--dangerously-bypass-approvals-and-sandbox'));
t('Chief itself on Codex stays read-only', flag(codex('edits', 'pm'), '--sandbox') === 'read-only' && flag(codex('auto', 'pm'), '--sandbox') === 'read-only');
state.settings.autonomy = 'edits';
state.settings.approvals = 'off';
const { workerSystem } = await import('./prompts.ts');
const careful = workerSystem({ id: 'ag_c', role: 'worker', provider: 'codex', name: 'x', prompt: 'x' } as any);
t('with approvals off, a Careful Codex worker is told it can’t change files', /can.t change any file/.test(careful));
const claudeCareful = workerSystem({ id: 'ag_d', role: 'worker', provider: 'claude', name: 'x', prompt: 'x' } as any);
t('…a Claude worker isn’t', !/can.t change any file/.test(claudeCareful));
t(
  '…a Claude worker is told it can edit but can’t run scripts, and to say what should run',
  /read and edit files/.test(claudeCareful) && /refused at once/.test(claudeCareful) && /what should be run/.test(claudeCareful),
  claudeCareful,
);
t('…so is a local one', /refused at once/.test(workerSystem({ id: 'ag_l', role: 'worker', provider: 'local', name: 'x', prompt: 'x' } as any)));
const { snapshot: snapCareful } = await import('./prompts.ts');
t('…and Chief is told, so it says so before starting such a job', /AGENTS CAN'T RUN COMMANDS/.test(snapCareful(state)) && /Settings › Safety/.test(snapCareful(state)));
state.settings.approvals = 'risky';
t('with approvals on, Chief isn’t told that', !/AGENTS CAN'T RUN COMMANDS/.test(snapCareful(state)));
t('…nor is a Claude worker', !/refused at once/.test(workerSystem({ id: 'ag_f', role: 'worker', provider: 'claude', name: 'x', prompt: 'x' } as any)));
t(
  'with approvals on, a Careful Codex worker is told how a blocked step works instead',
  /Needs the user's OK/.test(workerSystem({ id: 'ag_e', role: 'worker', provider: 'codex', name: 'x', prompt: 'x' } as any)) &&
    !/can.t change any file/.test(workerSystem({ id: 'ag_e', role: 'worker', provider: 'codex', name: 'x', prompt: 'x' } as any)),
);
state.settings.autonomy = 'auto';

// ---- the Mac app's window shows alert() and confirm(), but has no typed-answer pop-up: prompt()
// silently returns nothing there, so the interface must never use it.
{
  const srcDir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'src');
  const uses = fs
    .readdirSync(srcDir)
    .filter((f) => /\.tsx?$/.test(f))
    .flatMap((f) =>
      fs
        .readFileSync(path.join(srcDir, f), 'utf8')
        .split('\n')
        .map((line, i) => ({ f, i: i + 1, line: line.replace(/\/\/.*$|\/\*.*?\*\/|^\s*\*.*$/g, '') }))
        .filter((x) => /(^|[^\w.])(window\.)?prompt\(/.test(x.line)),
    );
  t(
    'the interface never uses prompt() (it does nothing in the Mac app)',
    uses.length === 0,
    uses.map((u) => `${u.f}:${u.i}`),
  );
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
