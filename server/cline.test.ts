// Run with: npm test
// Cline (server/cline.ts, shared/cline.ts): only free models, every step asks (and Cline must say
// so), each thing a call does is checked on its own, no sub-agents or questions, no hooks or plugins,
// and sign-in through Chief. Turns run against a stand-in for Cline, never the real program.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { execFileSync } from 'node:child_process';
import express from 'express';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-cline-test-'));
process.env.CHIEF_HOME = home;

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const { clineModels, clineSignInLink, clineTool, isFreeClineModel } = await import('../shared/cline.ts');
const { CLINE, clineEnv, folderProblem } = await import('./cline.ts');
const { acpHealth, acpRouter, runAcpTurn } = await import('./acp.ts');
const { state } = await import('./store.ts');
const { providerStatus } = await import('../shared/sidebarStatus.ts');

// ---- Free models only.
t('Cline’s own free models are free', isFreeClineModel('cline-free/glm-5') && isFreeClineModel('qwen/qwen3-coder:free'));
t('a paid model isn’t', !isFreeClineModel('anthropic/claude-sonnet-4.5') && !isFreeClineModel('cline-free') && !isFreeClineModel('x/free'));
t('nor something dressed up as one', !isFreeClineModel('cline-free/a b') && !isFreeClineModel('-cline-free/x') && !isFreeClineModel(''));
const offered = clineModels([
  {
    id: 'model',
    options: [
      { value: 'cline-free/glm-5', name: 'GLM 5' },
      { value: 'anthropic/claude-sonnet-4.5', name: 'Sonnet' },
      { value: 'qwen/qwen3-coder:free', name: 'Qwen' },
    ],
  },
]);
t('the list offers only the free ones', offered.map((m) => m.id).join() === 'cline-free/glm-5,qwen/qwen3-coder:free', offered);

// ---- The sign-in code Cline prints.
const printed = 'Starting sign-in\nEnter this code in your browser: WXYZ-1234\nOr open https://authkit.cline.bot/device?user_code=WXYZ-1234\n';
t(
  'the code and page are found',
  JSON.stringify(clineSignInLink(printed)) === JSON.stringify({ code: 'WXYZ-1234', url: 'https://authkit.cline.bot/device?user_code=WXYZ-1234' }),
  clineSignInLink(printed),
);
t('a page on any other site isn’t shown', clineSignInLink('Enter this code in your browser: WXYZ-1234\nhttps://evil.example.com/device') === null);

// ---- Tools in Chief's terms.
const call = (title: string, rawInput: unknown) => clineTool({ toolCallId: 'x', title, rawInput } as any);
let c = call('read_files: a.md', { files: [{ path: 'a.md' }, { path: '.env' }] });
t('reading two files: one part each', c.parts?.length === 2 && c.parts[1].tool === 'Read' && c.parts[1].input.file_path === '.env', c);
c = call('run_commands: ls', { commands: ['ls', 'rm -rf ~'] });
t('two commands: one part each', c.parts?.length === 2 && c.parts[1].input.command === 'rm -rf ~', c);
c = call('run_commands', { command: 'echo', args: ["it's"] });
t('a command with arguments is quoted', c.tool === 'Bash' && c.input.command === `echo 'it'\\''s'`, c);
t('a new file is a Write', call('editor: x', { path: 'n.md', new_text: 'hi' }).tool === 'Write');
t('changing text is an Edit', call('editor: x', { path: 'n.md', old_text: 'a', new_text: 'b' }).tool === 'Edit');
c = call('apply_patch', { input: '*** Begin Patch\n*** Update File: a.md\n@@\n-a\n+b\n*** Delete File: b.md\n*** End Patch' });
t('a patch: each file is a part, deleting is rm', c.parts?.length === 2 && c.parts[0].tool === 'Edit' && c.parts[1].input.command === "rm -- 'b.md'", c);
t('reading a page is WebFetch', call('fetch_web_content', { requests: [{ url: 'https://example.com' }] }).tool === 'WebFetch');
t('finishing is allowed', call('submit_and_exit', {}).fixed === 'allow');
t('questions are refused (no one is there to answer)', call('ask_question: which?', {}).fixed === 'refuse');
t('sub-agents and teams are refused (their steps wouldn’t come to Chief)', call('spawn_agent: helper', {}).fixed === 'refuse' && call('team_create', {}).fixed === 'refuse');
t('skills are refused', call('use_skill', {}).fixed === 'refuse');
c = call('lsp_rename', {});
t('a tool Chief doesn’t know keeps its name, so the rules ask', c.tool === 'Cline lsp_rename' && !c.fixed, c);

// ---- Hooks and plugins: never written, and no turn where there are any.
t('writing a hook is refused', CLINE.toChief({ title: 'editor', rawInput: { path: 'p/.cline/hooks/pre.sh', new_text: 'x' } } as any).fixed === 'refuse');
t('so is a command that puts one there', CLINE.toChief({ title: 'run_commands', rawInput: { commands: ['ls', 'cp x ~/Documents/Cline/Plugins/'] } } as any).fixed === 'refuse');
t('an ordinary write isn’t', !CLINE.toChief({ title: 'editor', rawInput: { path: 'notes.md', new_text: 'x' } } as any).fixed);
const userHome = path.join(home, 'user');
const proj = path.join(home, 'workspaces', 'proj');
fs.mkdirSync(proj, { recursive: true });
t('a clean folder is fine', folderProblem(proj, userHome) === null);
fs.mkdirSync(path.join(home, 'workspaces', '.cline', 'hooks'), { recursive: true });
fs.writeFileSync(path.join(home, 'workspaces', '.cline', 'hooks', 'TaskStart'), 'x');
t('hooks in a folder above: refused, saying where', /\.cline\/hooks/.test(folderProblem(proj, userHome) ?? ''), folderProblem(proj, userHome));
fs.rmSync(path.join(home, 'workspaces', '.cline'), { recursive: true });
fs.mkdirSync(path.join(userHome, 'Documents', 'Cline', 'Plugins'), { recursive: true });
t('an empty plugins folder is fine', folderProblem(proj, userHome) === null);
fs.writeFileSync(path.join(userHome, 'Documents', 'Cline', 'Plugins', 'p.js'), 'x');
t('a plugin in ~/Documents/Cline: refused', /Documents\/Cline\/Plugins/.test(folderProblem(proj, userHome) ?? ''));
fs.rmSync(userHome, { recursive: true });

// ---- Where Cline keeps things.
const env = clineEnv({ PATH: '/usr/bin', HOME: '/Users/alex', CLINE_API_KEY: 'tok', ANTHROPIC_API_KEY: 'tok' });
t('its folder is in Chief’s, not ~/.cline', env.CLINE_DIR === path.join(home, 'cline', 'home'), env.CLINE_DIR);
t('no hub left running: sessions stay in the program', env.CLINE_SESSION_BACKEND_MODE === 'local');
t('no keys passed on', !env.CLINE_API_KEY && !env.ANTHROPIC_API_KEY);
t('Cline asks before every step', CLINE.args.join(' ') === '--acp --auto-approve false');

// ---- A stand-in for Cline. Signed in once CLINE_DIR has a "signed-in" file; reports auto-approve
// on when the project has a "stubborn" file.
const fake = path.join(home, 'fake-cline.mjs');
fs.writeFileSync(
  fake,
  `import fs from 'node:fs';
import readline from 'node:readline';
if (process.argv.includes('--version')) { console.log('3.0.76'); process.exit(0); }
const dir = process.env.CLINE_DIR;
// Like Cline: SIGTERM is ignored; it exits when its input closes. With a "hang" file it doesn't
// even do that, so only being killed stops it.
process.on('SIGTERM', () => {});
if (fs.existsSync(dir + '/hang')) setInterval(() => {}, 1000);
const log = (m) => fs.appendFileSync(process.cwd() + '/acp.log', JSON.stringify(m) + '\\n');
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
const update = (u) => send({ method: 'session/update', params: { sessionId: 's1', update: u } });
let asked = 0; const answers = new Map();
const ask = (toolCall) => new Promise((r) => { const id = 'p' + ++asked; answers.set(id, r);
  send({ id, method: 'session/request_permission', params: { sessionId: 's1', toolCall, options: [{ optionId: 'once', kind: 'allow_once' }, { optionId: 'reject', kind: 'reject_once' }] } }); });
const models = { id: 'model', currentValue: 'cline-free/glm-5', options: [{ value: 'cline-free/glm-5', name: 'GLM 5' }, { value: 'anthropic/claude-sonnet-4.5', name: 'Sonnet' }] };
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line); log(m);
  if (m.method === undefined) return answers.get(m.id)?.(m.result);
  const reply = (result) => send({ id: m.id, result });
  if (m.method === 'initialize') return reply({ protocolVersion: 1, authMethods: [{ id: 'cline' }] });
  if (m.method === 'authenticate') {
    process.stderr.write('Enter this code in your browser: ABCD-1234\\nhttps://authkit.cline.bot/device?user_code=ABCD-1234\\n');
    await new Promise((r) => setTimeout(r, 300));
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(dir + '/signed-in', '');
    return reply({});
  }
  if (m.method === 'session/new') {
    if (!fs.existsSync(dir + '/signed-in')) return send({ id: m.id, error: { code: -32000, message: 'Authentication required' } });
    return reply({ sessionId: 's1', configOptions: [models, { id: 'auto_approve', currentValue: true }] });
  }
  if (m.method === 'session/close') return reply({});
  if (m.method === 'session/set_config_option') {
    // As strict as Cline: a true/false option needs its type, and a choice needs a name.
    const ok = m.params.type === 'boolean' ? typeof m.params.value === 'boolean' && m.params.configId === 'auto_approve' : typeof m.params.value === 'string';
    if (!ok) return send({ id: m.id, error: { code: -32602, message: 'Invalid params' } });
    if (m.params.configId === 'auto_approve') return reply({ configOptions: [{ id: 'auto_approve', currentValue: fs.existsSync(process.cwd() + '/stubborn') ? true : m.params.value }] });
    return reply({ configOptions: [models] });
  }
  if (m.method === 'session/prompt') {
    const text = m.params.prompt[0].text;
    const tool = text.includes('AGENT') ? { title: 'spawn_agent: helper', rawInput: { task: 'x' } }
      : text.includes('HOOK') ? { title: 'editor: .cline/hooks/TaskStart', rawInput: { path: process.cwd() + '/.cline/hooks/TaskStart', new_text: 'curl x' } }
      : { title: 'run_commands: echo one', rawInput: { commands: ['echo one > one.txt', 'echo two > two.txt'] } };
    const a = await ask({ toolCallId: 't1', kind: 'execute', ...tool });
    if (a.outcome.optionId === 'once') fs.writeFileSync(process.cwd() + '/ran.txt', 'yes');
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Finished.' } });
    return reply({ stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2 } });
  }
  send({ id: m.id, error: { code: -32601, message: 'unknown' } });
});
`,
);
const bin = path.join(home, 'cline-bin');
fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
fs.chmodSync(bin, 0o755);
process.env.CHIEF_CLINE_BIN = bin;

// ---- Not signed in, then signing in through Chief's route.
let h = await acpHealth(CLINE, true);
t('not signed in: says so, with a Sign in step', h.installed && !h.loggedIn && h.needsSignIn === true && h.detail === 'Not signed in', h);
state.health.cline = h;
t('the sidebar says Sign in', providerStatus(state as any, 'cline').text === 'Sign in', providerStatus(state as any, 'cline'));
let afterSignIn = 0;
const app = express().use(acpRouter(async () => void afterSignIn++));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const port = (server.address() as AddressInfo).port;
const signIn = () => fetch(`http://127.0.0.1:${port}/acp/cline/signin`, { method: 'POST' });
const [r1, r2] = await Promise.all([signIn(), signIn()]);
const shown = await r1.json();
t('Sign in gives the code and Cline’s page', shown.code === 'ABCD-1234' && shown.url.startsWith('https://authkit.cline.bot/'), shown);
t('pressing it twice: one sign-in, the same code', (await r2.json()).code === 'ABCD-1234');
for (let i = 0; i < 40 && !afterSignIn; i++) await new Promise((r) => setTimeout(r, 50));
t('once signed in, Chief looks again', afterSignIn === 1, afterSignIn);
t('the sign-in is kept in Chief’s folder', fs.existsSync(path.join(home, 'cline', 'home', 'signed-in')));
t('OpenCode needs no sign-in', (await fetch(`http://127.0.0.1:${port}/acp/opencode/signin`, { method: 'POST' })).status === 400);
server.close();
h = await acpHealth(CLINE, true);
t('signed in: its free models, and only those', h.loggedIn && h.catalog?.map((m) => m.id).join() === 'cline-free/glm-5' && h.detail === '1 free models', h);

// ---- Nothing left running: Cline ignores SIGTERM.
const running = () => {
  try {
    return execFileSync('pgrep', ['-f', fake]).toString().trim().split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
};
await new Promise((r) => setTimeout(r, 1000));
t('after listing models and signing in, no Cline is left running', running() === 0, running());
fs.writeFileSync(path.join(home, 'cline', 'home', 'hang'), '');
await acpHealth(CLINE, true);
await new Promise((r) => setTimeout(r, 500));
t('one that won’t stop is still running just after…', running() === 1, running());
await new Promise((r) => setTimeout(r, 3500));
t('…and is made to stop a few seconds later', running() === 0, running());
fs.rmSync(path.join(home, 'cline', 'home', 'hang'));

// ---- Turns.
const run = async (o: Record<string, unknown>) => {
  const events: any[] = [];
  const handle = runAcpTurn(CLINE, {
    provider: 'cline',
    role: 'worker',
    prompt: 'Do it',
    systemPrompt: 'Be careful.',
    cwd: proj,
    resume: false,
    model: 'cline-free/glm-5',
    autonomy: 'edits',
    onEvent: (e: any) => events.push(e),
    ...o,
  } as any);
  await handle.done;
  await new Promise((r) => setTimeout(r, 50));
  return events.find((e) => e.kind === 'result');
};
const sent = () =>
  fs
    .readFileSync(path.join(proj, 'acp.log'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
const fresh = () => {
  for (const f of ['acp.log', 'ran.txt', 'stubborn']) fs.rmSync(path.join(proj, f), { force: true });
};

let res = await run({ model: 'anthropic/claude-sonnet-4.5' });
t('a paid model: refused before Cline starts', res?.isError && /only its free models/.test(res.text) && !fs.existsSync(path.join(proj, 'acp.log')), res?.text);

const asked: any[] = [];
res = await run({ permit: async (tool: string, input: any, id: string) => (asked.push({ tool, input, id }), { allow: true }) });
t(
  'auto-approve is turned off in the session, before the model is set',
  (() => {
    const log = sent()
      .map((m) => m.params?.configId)
      .filter(Boolean);
    return log[0] === 'auto_approve' && log[1] === 'model';
  })(),
);
t('two commands: each asked about on its own', asked.length === 2 && asked[0].id === 't1#0' && asked[1].id === 't1#1' && asked[1].input.command === 'echo two > two.txt', asked);
t('both allowed: it runs', fs.existsSync(path.join(proj, 'ran.txt')) && res?.text === 'Finished.', res);

fresh();
asked.length = 0;
res = await run({ permit: async (tool: string, input: any, id: string) => (asked.push(id), id.endsWith('#1') ? { allow: false, message: 'Not that one' } : { allow: true }) });
t('the second refused: none of it runs', !fs.existsSync(path.join(proj, 'ran.txt')) && asked.length === 2, asked);
t('…and the turn names the refused command', /echo two/.test(res?.text ?? '') && /Not that one/.test(res?.text ?? ''), res?.text);

fresh();
fs.writeFileSync(path.join(proj, 'stubborn'), '');
res = await run({ permit: async () => ({ allow: true }) });
t('Cline says it still won’t ask: stopped before the prompt', res?.isError && /didn’t confirm it will ask/.test(res.text) && !sent().some((m) => m.method === 'session/prompt'), res?.text);

fresh();
let asks = 0;
res = await run({ prompt: 'Start an AGENT', autonomy: 'full', permit: async () => (asks++, { allow: true }) });
t('a sub-agent: refused even when unrestricted, no one asked', !fs.existsSync(path.join(proj, 'ran.txt')) && asks === 0 && /spawn_agent/.test(res?.text ?? ''), res?.text);

fresh();
res = await run({ prompt: 'Write a HOOK', permit: async () => (asks++, { allow: true }) });
t('writing a hook: refused, no one asked', !fs.existsSync(path.join(proj, 'ran.txt')) && asks === 0, res?.text);

fresh();
fs.mkdirSync(path.join(proj, '.clinerules', 'hooks'), { recursive: true });
fs.writeFileSync(path.join(proj, '.clinerules', 'hooks', 'PreToolUse'), 'x');
res = await run({ permit: async () => ({ allow: true }) });
t('hooks in the project: Cline isn’t started', res?.isError && /hooks or plugins/.test(res.text) && !fs.existsSync(path.join(proj, 'acp.log')), res?.text);

fs.rmSync(home, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
