// Run with: npm test (or npx tsx server/opencode.test.ts)
// Agents on OpenCode's free models (shared/opencode.ts, server/opencode.ts): OpenCode always asks
// before every step and never reads the project's own settings; its tools read as Chief's; only the
// free models that keep nothing start switched on; and a turn, run against a stand-in for OpenCode
// that speaks the same protocol, asks Chief about each step and stops when one is refused.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-opencode-test-'));
process.env.CHIEF_HOME = home;
process.env.ANTHROPIC_API_KEY = 'tok';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const { opencodeConfig, chiefTool, modelsFrom, freeTerms } = await import('../shared/opencode.ts');
const { readUpdate, acpState, flushText } = await import('../shared/acp.ts');
const { catalog, enabledModels, emptyModelPrefs } = await import('../shared/models.ts');
const { opencodeEnv, OPENCODE } = await import('./opencode.ts');
const { allowedUnasked, firstMessage, runAcpTurn } = await import('./acp.ts');
const runOpenCodeTurn = (o: Parameters<typeof runAcpTurn>[1]) => runAcpTurn(OPENCODE, o);

// ---- The settings OpenCode runs with.
const cfg = opencodeConfig();
t('every step asks (OpenCode’s own default allows everything)', JSON.stringify(cfg.permissions) === JSON.stringify([{ action: '*', resource: '*', effect: 'ask' }]));
t('no self-updates, no sharing, no formatters changing files', cfg.update === 'disable' && cfg.share === 'disabled' && cfg.formatter === false && cfg.snapshots === false);
const env = opencodeEnv();
t('the project folder’s own OpenCode settings are switched off', env.OPENCODE_DISABLE_PROJECT_CONFIG === '1');
t('Chief’s settings are what OpenCode reads', JSON.stringify(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)) === JSON.stringify(cfg));
t(
  'OpenCode keeps its data in Chief’s folder',
  [env.XDG_DATA_HOME, env.XDG_CONFIG_HOME, env.XDG_CACHE_HOME, env.XDG_STATE_HOME].every((d) => d!.startsWith(path.join(home, 'opencode'))),
);
t('no provider keys reach it', env.ANTHROPIC_API_KEY === undefined);
t('nor the user’s own Claude Code instructions', env.OPENCODE_DISABLE_CLAUDE_CODE === '1');

// ---- Its tools in Chief's terms.
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
t('write → Write', same(chiefTool({ name: 'write', rawInput: { path: '/p/a.md', content: 'hi' } }), { tool: 'Write', input: { file_path: '/p/a.md', content: 'hi' } }));
t('edit → Edit', same(chiefTool({ name: 'edit', rawInput: { path: '/p/a.md', oldString: 'a', newString: 'b' } }), { tool: 'Edit', input: { file_path: '/p/a.md', old_string: 'a', new_string: 'b' } }));
t('shell → Bash, with its folder', same(chiefTool({ name: 'shell', rawInput: { command: 'ls', workdir: '/p' } }), { tool: 'Bash', input: { command: 'ls', cwd: '/p' } }));
t('a path only in locations is still found', (chiefTool({ name: 'read', rawInput: {}, locations: [{ path: '/p/x' }] }).input as any).file_path === '/p/x');
t('a tool Chief doesn’t know keeps its name (and the rules ask about it)', chiefTool({ name: 'lsp_rename', rawInput: {} }).tool === 'OpenCode lsp_rename');

// ---- Its messages as Chief's events.
const seen: any[] = [];
const st = acpState(chiefTool);
const up = (u: any) => readUpdate(u, (e) => seen.push(e), st);
up({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Hmm.' } });
up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Writing ' } });
up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'it.' } });
up({ sessionUpdate: 'tool_call', toolCallId: 'c1', name: 'write', status: 'pending', rawInput: {} });
t('a step isn’t shown before its input is known', !seen.some((e) => e.kind === 'tool'));
// Later updates leave the tool's name out: it's remembered from the first.
up({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', kind: 'edit', status: 'in_progress', rawInput: { path: '/p/a.md', content: 'x' } });
up({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', kind: 'edit', status: 'in_progress', rawInput: { path: '/p/a.md', content: 'x' } });
up({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Wrote file' } }] });
const kinds = seen.map((e) => e.kind).join(',');
t('thinking, text, then the step once, then its result', kinds === 'thinking,delta,delta,text,tool,tool_result', kinds);
t('the step reads as Chief’s Write', seen.find((e) => e.kind === 'tool')?.name === 'Write');
t('its result is OpenCode’s text', seen.find((e) => e.kind === 'tool_result')?.output === 'Wrote file');
seen.length = 0;
up({
  sessionUpdate: 'plan',
  entries: [
    { content: 'Read', status: 'completed' },
    { content: 'Write', status: 'weird' },
  ],
});
t(
  'a plan becomes the to-do list',
  same(seen[0]?.todos, [
    { text: 'Read', status: 'completed' },
    { text: 'Write', status: 'pending' },
  ]),
  seen[0],
);
up({ sessionUpdate: 'usage_update', cost: { amount: 0, currency: 'USD' } });
t('cost is passed on', seen[1]?.kind === 'cost' && seen[1].usd === 0);
up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } });
seen.length = 0;
flushText(st, (e) => seen.push(e));
t('the last message is the turn’s answer', st.last === 'Done.');

// ---- Which models are offered, and which start switched on.
const configOptions = [
  {
    id: 'model',
    options: [
      { value: 'opencode/deepseek-v4.1-flash-free', name: 'OpenCode / DeepSeek V4.1 Flash Free' },
      { value: 'opencode/big-pickle', name: 'OpenCode / Big Pickle' },
      { value: 'opencode/new-mystery-free', name: 'OpenCode / New Mystery' },
      { value: 'anthropic/claude-x', name: 'Anthropic / Claude' },
      { value: 'opencode/$(rm -rf ~)', name: 'bad' },
    ],
  },
];
const list = modelsFrom(configOptions);
t(
  'only OpenCode’s own models, with tidy ids',
  same(
    list.map((m) => m.id),
    ['opencode/deepseek-v4.1-flash-free', 'opencode/big-pickle', 'opencode/new-mystery-free'],
  ),
  list.map((m) => m.id),
);
t('labels without “OpenCode /”', list[0].label === 'DeepSeek V4.1 Flash Free');
t('each says what it does with what you send', /keeps nothing/.test(list[0].note) && /improve/.test(list[1].note));
t('a model Chief doesn’t know is taken to keep what you send', freeTerms('opencode/new-mystery-free').keepsNothing === false);
const health = { opencode: { installed: true, loggedIn: true, version: 'OpenCode 2.4.5', detail: '', catalog: list } } as any;
t(
  'only the ones that keep nothing start switched on',
  same(
    enabledModels('opencode', emptyModelPrefs(), health).map((m) => m.id),
    ['opencode/deepseek-v4.1-flash-free'],
  ),
);
t('the rest are listed, to switch on by choice', catalog('opencode', emptyModelPrefs(), health).length === 3);

// ---- With approvals off, what Chief's rules would ask about is refused.
const cwd = path.join(fs.realpathSync(home), 'workspaces', 'proj');
fs.mkdirSync(cwd, { recursive: true });
t('reading a key file is refused', !allowedUnasked('Read', { file_path: path.join(cwd, '.env') }, cwd, false));
t('so is writing outside the project', !allowedUnasked('Write', { file_path: path.join(home, 'elsewhere.md'), content: 'x' }, cwd, false));
t('an ordinary file in the project is fine', allowedUnasked('Write', { file_path: path.join(cwd, 'notes.md'), content: 'x' }, cwd, false));
t('a step Chief doesn’t know is refused', !allowedUnasked('OpenCode lsp_rename', {}, cwd, false));
t('instructions go first, marked as such', firstMessage(' Be brief. ', 'Hi').startsWith('<instructions>\nBe brief.\n</instructions>\n\nHi'));

// ---- A turn, against a stand-in for OpenCode.
const fake = path.join(home, 'fake-opencode.mjs');
fs.writeFileSync(
  fake,
  `import fs from 'node:fs';
import readline from 'node:readline';
const log = (m) => fs.appendFileSync(process.cwd() + '/acp.log', JSON.stringify(m) + '\\n');
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
const update = (u) => send({ method: 'session/update', params: { sessionId: 's1', update: u } });
let asked = 0; const answers = new Map();
const ask = (toolCall) => new Promise((r) => { const id = 'p' + ++asked; answers.set(id, r);
  send({ id, method: 'session/request_permission', params: { sessionId: 's1', toolCall, options: [{ optionId: 'once', kind: 'allow_once' }, { optionId: 'always', kind: 'allow_always' }, { optionId: 'reject', kind: 'reject_once' }] } }); });
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line); log(m);
  if (m.method === undefined) return answers.get(m.id)?.(m.result);
  const reply = (result) => send({ id: m.id, result });
  if (m.method === 'initialize') return reply({ protocolVersion: 1 });
  if (m.method === 'session/new') return reply({ sessionId: 's1', configOptions: [] });
  if (m.method === 'session/resume') return m.params.sessionId === 's1' ? reply({}) : send({ id: m.id, error: { code: -32002, message: 'no such session' } });
  if (m.method === 'session/set_config_option') return reply({});
  if (m.method === 'session/prompt') {
    const text = m.params.prompt[0].text;
    const file = text.includes('OUTSIDE') ? '../outside.md' : 'out.md';
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', name: 'write', status: 'pending', rawInput: {} });
    const call = { toolCallId: 't1', name: 'write', title: 'write', kind: 'edit', rawInput: { path: process.cwd() + '/' + file, content: 'hello' } };
    const a = await ask(call);
    // OpenCode asks again about a write outside its folder: the same call, now with the change shown.
    const again = file.startsWith('..') && a.outcome.optionId === 'once' ? await ask({ ...call, content: [{ type: 'diff', path: call.rawInput.path, oldText: null, newText: 'hello' }] }) : a;
    if (again.outcome.optionId !== 'once') return reply({ stopReason: 'cancelled', usage: { inputTokens: 10, outputTokens: 1 } });
    if (a.outcome.optionId !== 'once') return reply({ stopReason: 'cancelled', usage: { inputTokens: 10, outputTokens: 1 } });
    fs.writeFileSync(process.cwd() + '/' + file, 'hello');
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawInput: call.rawInput, content: [{ type: 'content', content: { type: 'text', text: 'Wrote' } }] });
    update({ sessionUpdate: 'usage_update', cost: { amount: 0, currency: 'USD' } });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All done.' } });
    return reply({ stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 5 } });
  }
  send({ id: m.id, error: { code: -32601, message: 'unknown' } });
});
`,
);
const bin = path.join(home, 'opencode-bin');
fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
fs.chmodSync(bin, 0o755);

const run = async (o: Partial<Parameters<typeof runOpenCodeTurn>[0]>) => {
  const events: any[] = [];
  const h = runOpenCodeTurn({
    provider: 'opencode',
    role: 'worker',
    prompt: 'Write it',
    systemPrompt: 'Be careful.',
    cwd,
    resume: false,
    model: 'opencode/deepseek-v4.1-flash-free',
    autonomy: 'edits',
    onEvent: (e: any) => events.push(e),
    ...o,
  } as any);
  await h.done;
  await new Promise((r) => setTimeout(r, 50));
  return { events, result: events.find((e) => e.kind === 'result') };
};
const sent = () =>
  fs
    .readFileSync(path.join(cwd, 'acp.log'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));

delete process.env.CHIEF_OPENCODE_BIN;
let r = await run({});
t('not set up: says where to set it up', r.result?.isError && /Settings › AI accounts/.test(r.result.text), r.result?.text);
process.env.CHIEF_OPENCODE_BIN = bin;
r = await run({ model: '' });
t('no model switched on: refuses rather than use OpenCode’s default', r.result?.isError && /No OpenCode model/.test(r.result.text), r.result?.text);

const asked: any[] = [];
r = await run({ permit: async (tool, input, id) => (asked.push({ tool, input, id }), { allow: true }) });
t('each step goes to Chief, in Chief’s terms', asked.length === 1 && asked[0].tool === 'Write' && asked[0].input.file_path === path.join(cwd, 'out.md') && asked[0].id === 't1', asked);
t('allowed: the step runs', fs.existsSync(path.join(cwd, 'out.md')));
t('the answer is the agent’s last message', r.result?.text === 'All done.' && !r.result.isError, r.result);
t('tokens and cost are counted', r.result?.tokensIn === 105 && r.result.tokensOut === 20 && r.result.costUsd === 0, r.result);
t(
  'the session and model are reported',
  r.events.some((e) => e.kind === 'session' && e.sessionId === 's1') && r.events.some((e) => e.kind === 'model' && e.model === 'opencode/deepseek-v4.1-flash-free'),
);
let log = sent();
t(
  'the chosen model is set',
  log.some((m) => m.method === 'session/set_config_option' && m.params.value === 'opencode/deepseek-v4.1-flash-free'),
);
t('a new session gets the instructions first', /^<instructions>\nBe careful\./.test(log.find((m) => m.method === 'session/prompt').params.prompt[0].text));
t('Chief answers “once”, never “always”', log.some((m) => m.result?.outcome?.optionId === 'once') && !log.some((m) => m.result?.outcome?.optionId === 'always'));

fs.rmSync(path.join(cwd, 'acp.log'));
fs.rmSync(path.join(cwd, 'out.md'));
r = await run({ permit: async () => ({ allow: false, message: 'Not that file' }) });
t('refused: the step doesn’t run', !fs.existsSync(path.join(cwd, 'out.md')));
t('…and the turn says which step and why it stopped', /Stopped: the step “write .*out\.md” wasn’t allowed \(Not that file\)\./.test(r.result?.text ?? '') && !r.result.isError, r.result?.text);
t(
  'Chief answers “reject”',
  sent().some((m) => m.result?.outcome?.optionId === 'reject'),
);

fs.rmSync(path.join(cwd, 'acp.log'));
const outside = path.join(cwd, '..', 'outside.md');
r = await run({ prompt: 'Write OUTSIDE the project' });
t('approvals off: a step the rules would ask about is refused, no one asked', !fs.existsSync(outside) && /Stopped: the step “write .*outside\.md”/.test(r.result?.text ?? ''), r.result?.text);

fs.rmSync(path.join(cwd, 'acp.log'));
r = await run({ prompt: 'Write OUTSIDE the project', autonomy: 'full', permit: async () => ({ allow: false }) });
t('unrestricted: nothing is checked', fs.existsSync(outside));
fs.rmSync(outside);

fs.rmSync(path.join(cwd, 'acp.log'));
let asks = 0;
r = await run({ prompt: 'Write OUTSIDE the project', permit: async () => (asks++, { allow: true }) });
t('OpenCode asking twice about one step: the user is asked once', asks === 1 && fs.existsSync(outside) && sent().filter((m) => m.result?.outcome).length === 2, { asks });
fs.rmSync(outside);

fs.rmSync(path.join(cwd, 'acp.log'));
r = await run({ resume: true, sessionId: 's1', prompt: 'And again', permit: async () => ({ allow: true }) });
log = sent();
t('a later turn carries on in the same session, without replaying it', log.some((m) => m.method === 'session/resume') && !log.some((m) => m.method === 'session/new' || m.method === 'session/load'));
t('…and isn’t given the instructions again', log.find((m) => m.method === 'session/prompt').params.prompt[0].text === 'And again');

fs.rmSync(path.join(cwd, 'acp.log'));
r = await run({ resume: true, sessionId: 'gone', prompt: 'Hello?', permit: async () => ({ allow: true }) });
log = sent();
t(
  'a session OpenCode no longer has: a new one, with the instructions',
  log.some((m) => m.method === 'session/new') && /^<instructions>/.test(log.find((m) => m.method === 'session/prompt').params.prompt[0].text) && r.result?.text === 'All done.',
);

fs.rmSync(path.join(cwd, 'acp.log'));
fs.rmSync(path.join(cwd, 'out.md'), { force: true });
const { state } = await import('./store.ts');
state.health.opencode = health.opencode;
r = await run({ model: '', permit: async () => ({ allow: true }) });
t(
  'no model named: the first switched on (one that keeps nothing)',
  sent().some((m) => m.method === 'session/set_config_option' && m.params.value === 'opencode/deepseek-v4.1-flash-free') && !r.result?.isError,
  r.result,
);

if (fails) process.exit(1);
process.exit(0);
