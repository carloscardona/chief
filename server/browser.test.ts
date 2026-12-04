// Run with: npx tsx server/browser.test.ts
// The browser for agents (browser.ts) against a stand-in for Playwright MCP: no real browser, no network.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-browser-test-'));
process.env.CHIEF_FAKE_SECRET = 'tok';
const home = process.env.CHIEF_HOME;

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- the stand-in: answers like Playwright MCP over stdio and logs every call to calls.jsonl
const fake = path.join(home, 'fake-playwright-mcp.mjs');
fs.writeFileSync(
  fake,
  `import fs from 'node:fs';
fs.writeFileSync('started.json', JSON.stringify({ argv: process.argv.slice(2), env: Object.keys(process.env), pid: process.pid }));
const tabs = [{ url: 'about:blank', title: '' }];
let cur = 0;
const log = (name, args) => fs.appendFileSync('calls.jsonl', JSON.stringify({ name, args }) + '\\n');
const tabList = () => tabs.map((x, i) => '- ' + i + ': ' + (i === cur ? '(current) ' : '') + '[' + x.title + '](' + x.url + ')').join('\\n');
const text = (s, isError) => ({ content: [{ type: 'text', text: s }], ...(isError ? { isError: true } : {}) });
const NAMES = ['browser_navigate','browser_navigate_back','browser_snapshot','browser_click','browser_type','browser_fill_form','browser_file_upload','browser_drop','browser_tabs','browser_take_screenshot','browser_evaluate','browser_run_code_unsafe','browser_network_requests','browser_cookie_list','browser_pdf_save'];
function call(name, a) {
  log(name, a);
  if (name === 'browser_navigate') {
    const url = a.url.endsWith('/to-local') ? 'http://127.0.0.1:4477/' : a.url;
    tabs[cur] = { url, title: 'Page' };
    fs.mkdirSync('.browser', { recursive: true });
    fs.writeFileSync('.browser/page-1.yml', '- heading "Hi" [ref=e1]\\n- textbox "Search" [ref=e2]');
    return text('### Page\\n- Page URL: ' + url + '\\n### Snapshot\\n- [Snapshot](.browser/page-1.yml)');
  }
  if (name === 'browser_tabs') {
    if (a.action === 'close') { tabs.splice(a.index ?? cur, 1); if (!tabs.length) tabs.push({ url: 'about:blank', title: '' }); cur = 0; }
    if (a.action === 'new') { tabs.push({ url: a.url || 'about:blank', title: 'New' }); cur = tabs.length - 1; }
    return text('### Result\\n' + tabList());
  }
  if (name === 'browser_evaluate') return text('### Result\\n"' + (a.target === 'pw' ? 'password ' : a.target === 'cc' ? 'text cc-number' : 'text ') + '"');
  if (name === 'browser_click' && a.target === 'jump') { tabs[cur] = { url: 'http://localhost:4477/approvals', title: 'Chief' }; }
  if (name === 'browser_click' && a.target === 'other') { tabs[cur] = { url: 'http://93.184.216.34/', title: 'Other' }; }
  return text('### Ran ' + name);
}
let buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.id === undefined) continue;
    let result;
    if (m.method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake' } };
    else if (m.method === 'tools/list') result = { tools: NAMES.map((name) => ({ name, description: 'd', inputSchema: { type: 'object', properties: {} } })) };
    else if (m.method === 'tools/call' && process.argv.includes('Gone')) continue; // a profile without the extension: never connects
    else if (m.method === 'tools/call') result = call(m.params.name, m.params.arguments ?? {});
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
  }
});
`,
);
const chromeFile = path.join(home, 'Google Chrome');
fs.writeFileSync(chromeFile, '');

const { state } = await import('./store.ts');
const b = await import('./browser.ts');
const { decide } = await import('./approvals.ts');
const { browserCheck, browserUrlProblem, check } = await import('./policy.ts');
b.setBrowserCommand([process.execPath, fake], chromeFile);

const cwd = path.join(home, 'proj');
fs.mkdirSync(cwd, { recursive: true });
fs.writeFileSync(path.join(cwd, 'notes.txt'), 'hi');
state.projects.push({ id: 'pr_1', name: 'Trip', path: cwd } as any);
const agent: any = { id: 'ag_web', role: 'worker', name: 'Web helper', provider: 'claude', browser: true, projectId: 'pr_1', cwd, activity: '' };
const plain: any = { ...agent, id: 'ag_plain', browser: false };
const rpc = (a: any, method: string, params?: any) => b.browserRpc(a, { jsonrpc: '2.0', id: 1, method, params }) as Promise<any>;
const call = (name: string, args: any = {}, a = agent) => rpc(a, 'tools/call', { name, arguments: args }).then((r) => r.result);
const txt = (r: any) => String(r?.content?.[0]?.text ?? '');
const calls = () =>
  fs.existsSync(path.join(cwd, 'calls.jsonl'))
    ? fs
        .readFileSync(path.join(cwd, 'calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const pending = () => state.approvals.filter((x) => x.status === 'pending');
/** Run a call, answering the approval it raises (if any) with `d`. */
async function answered(p: Promise<any>, d: 'approve' | 'deny', always = false) {
  let asked: any;
  for (let i = 0; i < 200 && !asked; i++) {
    asked = pending()[0];
    if (!asked) {
      const done = await Promise.race([p.then(() => true), sleep(10).then(() => false)]);
      if (done) break;
    }
  }
  if (asked) decide(asked.id, d, always);
  return { r: await p, asked };
}

// ---- rules
t('reading tools are free', browserCheck('browser_navigate', {}).need === 'free' && browserCheck('browser_snapshot', {}).need === 'free');
t(
  'code, network, cookies and PDFs are blocked',
  ['browser_evaluate', 'browser_run_code_unsafe', 'browser_network_requests', 'browser_cookie_list', 'browser_pdf_save'].every((n) => browserCheck(n, {}).need === 'block'),
);
t(
  'typing asks once per site; clicks are free (Careful: per site)',
  browserCheck('browser_type', {}).need === 'site' && browserCheck('browser_click', {}).need === 'free' && browserCheck('browser_click', {}, true).need === 'site',
);
t('uploads and dropped files ask each time', browserCheck('browser_file_upload', {}).need === 'each' && browserCheck('browser_drop', { paths: ['/x'] }).need === 'each');
t('dropping text counts as typing', browserCheck('browser_drop', { data: { 'text/plain': 'hi' } }).need === 'site');
t('extra browser contexts are blocked', browserCheck('browser_tabs', { action: 'new', isolatedContext: 'x' }).need === 'block');
t(
  'file:, chrome: and localhost are refused by the address rule',
  !!browserUrlProblem('file:///etc/passwd') && !!browserUrlProblem('chrome://settings') && !!browserUrlProblem('http://localhost:4477/'),
);
t('browser calls don’t go to the general approval rule', !check('mcp__browser__browser_click', {}, cwd).ask);

// ---- off by default
t('off by default: the proxy says so', /off/.test(txt(await call('browser_navigate', { url: 'http://93.184.215.14/' }))));
t('off: no tools offered', (await rpc(agent, 'tools/list')).result.tools.length === 0);
state.settings.browser = { mode: 'fresh', headed: false, profile: '', connect: 'token' };
state.settings.approvals = 'off';
t('with approvals off it’s still available, for the project’s own pages only', b.browserProblem() === null && b.ownPagesOnly());
state.settings.approvals = 'risky';
t('on: no problem', b.browserProblem() === null, b.browserProblem());

// ---- tools/list
const listed = (await rpc(agent, 'tools/list')).result.tools.map((x: any) => x.name);
t(
  'tools/list leaves out code, network, cookie and PDF tools',
  listed.includes('browser_navigate') && listed.includes('browser_type') && !listed.some((n: string) => /evaluate|run_code|network|cookie|pdf/.test(n)),
  listed,
);
t('an agent without the browser gets no tools', (await rpc(plain, 'tools/list')).result.tools.length === 0);
t('…and its calls are refused', /wasn’t given/.test(txt(await call('browser_navigate', { url: 'http://93.184.215.14/' }, plain))));

// ---- where it may go
for (const url of ['http://127.0.0.1:4477/api/approvals', 'http://localhost:4477/', 'http://[::1]:4477/', 'http://10.0.0.5/', 'http://192.168.1.1/', 'file:///etc/passwd', 'chrome://settings'])
  t(`refused before it reaches the browser: ${url}`, (await call('browser_navigate', { url })).isError && !calls().some((c) => c.name === 'browser_navigate'));
const opened = await call('browser_navigate', { url: 'http://93.184.215.14/' });
t('a public page opens', !opened.isError && calls().some((c) => c.name === 'browser_navigate'), txt(opened));
t('the page snapshot comes back in the result', txt(opened).includes('heading "Hi"') && !txt(opened).includes('[Snapshot]('), txt(opened));
const started = JSON.parse(fs.readFileSync(path.join(cwd, 'started.json'), 'utf8'));
t(
  'started isolated, headless, without page tools, with Chief’s window blocked',
  ['--isolated', '--headless', '--no-webmcp', '--blocked-origins'].every((f) => started.argv.includes(f)),
  started.argv,
);
const proxyArg = started.argv[started.argv.indexOf('--proxy-server') + 1] ?? '';
t(
  'it reaches the web only through Chief’s proxy, loopback addresses included',
  /^http:\/\/127\.0\.0\.1:\d+$/.test(proxyArg) && started.argv[started.argv.indexOf('--proxy-bypass') + 1] === '<-loopback>',
  started.argv,
);
const viaProxy = await new Promise<number>((r) => {
  const u = new URL(proxyArg);
  const q = http.request({ host: u.hostname, port: Number(u.port), path: 'http://192.168.1.1/' }, (res) => r(res.statusCode ?? 0));
  q.on('error', () => r(0));
  q.end();
});
t('…and that proxy refuses the local network', viaProxy === 403, viaProxy);
t('none of Chief’s environment reaches it', !started.env.includes('CHIEF_FAKE_SECRET') && !started.env.includes('CHIEF_HOME'), started.env);
t('a new tab can’t open a local page either', (await call('browser_tabs', { action: 'new', url: 'http://127.0.0.1:4477/' })).isError);
const redirected = await call('browser_navigate', { url: 'http://93.184.215.14/to-local' });
t(
  'a page that lands on Chief’s window is closed',
  redirected.isError && /Chief closed http:\/\/127\.0\.0\.1:4477/.test(txt(redirected)) && calls().some((c) => c.name === 'browser_tabs' && c.args.action === 'close'),
  txt(redirected),
);
await call('browser_navigate', { url: 'http://93.184.215.14/' });
const jumped = await call('browser_click', { element: 'Link', target: 'jump' });
t('a click that lands on localhost is closed too', jumped.isError && /Chief closed http:\/\/localhost:4477/.test(txt(jumped)), txt(jumped));

// ---- files
t('a screenshot file outside the project is refused', (await call('browser_take_screenshot', { filename: '../../x.png' })).isError);
t('uploading a file outside the project is refused', /outside the project/.test(txt(await call('browser_file_upload', { paths: ['/etc/hosts'] }))));

// ---- what asks
await call('browser_navigate', { url: 'http://93.184.215.14/' });
const before = state.approvals.length;
const clicked = await call('browser_click', { element: 'Button', target: 'e1' });
t('clicking doesn’t ask', !clicked.isError && state.approvals.length === before);
const typed = await answered(call('browser_type', { element: 'Search', target: 'q', text: 'flights' }), 'approve');
t('typing asks the first time on a site', !!typed.asked && typed.asked.tool === 'browser:type' && /93\.184\.215\.14/.test(typed.asked.summary) && !typed.r.isError, typed.asked?.summary);
const n = state.approvals.length;
const again = await call('browser_type', { element: 'Search', target: 'q', text: 'hotels' });
t('…then not again on that site this turn', !again.isError && state.approvals.length === n);
const pw = await answered(call('browser_type', { element: 'Password', target: 'pw', text: 'x' }), 'deny');
t('a password field asks even on an allowed site', pw.asked?.tool === 'browser:secret' && pw.r.isError && !calls().some((c) => c.name === 'browser_type' && c.args.target === 'pw'), pw.asked?.tool);
let threw = '';
const card = call('browser_fill_form', { fields: [{ target: 'cc', name: 'Card', type: 'textbox', value: '4' }] });
for (let i = 0; i < 100 && !pending().length; i++) await sleep(10);
try {
  decide(pending()[0].id, 'approve', true);
} catch (e: any) {
  threw = e.message;
}
t('a card field asks, and “always allow” isn’t offered for it', /each time/.test(threw), threw);
decide(pending()[0].id, 'deny');
await card;
const up = await answered(call('browser_file_upload', { paths: [path.join(cwd, 'notes.txt')] }), 'approve');
t('an upload from the project asks', up.asked?.tool === 'browser:upload' && /notes\.txt/.test(up.asked.summary) && !up.r.isError);
const up2 = await answered(call('browser_file_upload', { paths: [path.join(cwd, 'notes.txt')] }), 'deny');
t('…every time', up2.asked?.tool === 'browser:upload' && up2.r.isError);
state.settings.autonomy = 'edits';
const carefulClick = await answered(call('browser_click', { element: 'Button', target: 'e1' }), 'approve');
t('Careful mode: clicking asks (a yes to typing isn’t a yes to clicking)', carefulClick.asked?.tool === 'browser:act' && /Click/.test(carefulClick.asked.summary), carefulClick.asked?.summary);
state.settings.autonomy = 'auto';

// ---- always allow typing on a site (in the project)
b.stopBrowser(agent.id);
fs.rmSync(path.join(cwd, 'calls.jsonl'), { force: true });
await call('browser_navigate', { url: 'http://93.184.215.14/' });
const al = await answered(call('browser_type', { element: 'Search', target: 'q', text: 'x' }), 'approve', true);
t('after the turn ends, typing asks again', !!al.asked);
b.stopBrowser(agent.id);
await call('browser_navigate', { url: 'http://93.184.215.14/' });
const m = state.approvals.length;
t('“always allow” for typing on a site holds in the project', !(await call('browser_type', { element: 'Search', target: 'q', text: 'y' })).isError && state.approvals.length === m);

// ---- the agent's own pages: "project:/…" is the project folder, served by Chief to this agent only
fs.mkdirSync(path.join(cwd, 'site'), { recursive: true });
fs.writeFileSync(path.join(cwd, 'site', 'index.html'), '<h1>Fairway</h1>');
fs.writeFileSync(path.join(cwd, '.env'), 'KEY=tok');
fs.writeFileSync(path.join(cwd, 'site', 'server.pem'), 'tok');
fs.writeFileSync(path.join(home, 'outside.txt'), 'not the project’s');
fs.symlinkSync(path.join(home, 'outside.txt'), path.join(cwd, 'site', 'link.txt'));
const ownOpened = await call('browser_navigate', { url: 'project:/site/index.html' });
const ownUrl =
  calls()
    .filter((c) => c.name === 'browser_navigate')
    .at(-1)?.args.url ?? '';
t('project:/… opens the agent’s own page at its private address', !ownOpened.isError && /^http:\/\/127\.0\.0\.1:\d+\/site\/index\.html$/.test(ownUrl), [txt(ownOpened), ownUrl]);
t('…and it isn’t closed as a local page', !/Chief closed/.test(txt(ownOpened)));
const nowArgv: string[] = JSON.parse(fs.readFileSync(path.join(cwd, 'started.json'), 'utf8')).argv;
const ownProxy = nowArgv[nowArgv.indexOf('--proxy-server') + 1];
const viaOwnProxy = (target: string, method = 'GET') =>
  new Promise<{ status: number; body: string; csp: string }>((r) => {
    const u = new URL(ownProxy);
    const q = http.request({ host: u.hostname, port: Number(u.port), path: target, method }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => r({ status: res.statusCode ?? 0, body, csp: String(res.headers['content-security-policy'] ?? '') }));
    });
    q.on('error', () => r({ status: 0, body: '', csp: '' }));
    q.end();
  });
const origin = new URL(ownUrl).origin;
const page = await viaOwnProxy(`${origin}/site/`);
t('the agent’s browser can load its page through the filter', page.status === 200 && page.body.includes('Fairway'), page.status);
t(
  '…sent with a policy that keeps it off plain http (Chief’s window, other programs on this Mac)',
  /connect-src 'self' https: wss:/.test(page.csp) && /form-action 'self' https:/.test(page.csp) && !/http:/.test(page.csp),
  page.csp,
);
t('the filter still refuses every other local address', (await viaOwnProxy('http://127.0.0.1:4477/')).status === 403 && (await viaOwnProxy('http://192.168.1.1/')).status === 403);
for (const [what, p] of [
  ['a hidden file (.env)', '/.env'],
  ['a key file', '/site/server.pem'],
  ['a link to a file outside the folder', '/site/link.txt'],
  ['a path out of the folder', '/site/../../outside.txt'],
  ['an encoded path out of the folder', '/site/%2e%2e/%2e%2e/outside.txt'],
  ['the browser’s own files', '/.browser/page-1.yml'],
] as const)
  t(`not served: ${what}`, (await viaOwnProxy(origin + p)).status === 404);
t('only reading: a POST is refused', (await viaOwnProxy(`${origin}/site/index.html`, 'POST')).status === 405);
const ownBefore = state.approvals.length;
state.settings.autonomy = 'edits';
const ownTyped = await call('browser_type', { element: 'Email', target: 'q', text: 'alex@example.com' });
const ownClicked = await call('browser_click', { element: 'Sign up', target: 'e1' });
state.settings.autonomy = 'auto';
t('on its own page it types and clicks without asking, even in Careful mode', !ownTyped.isError && !ownClicked.isError && state.approvals.length === ownBefore);
const other: any = { ...agent, id: 'ag_other', cwd: path.join(home, 'other'), projectId: 'pr_2' };
fs.mkdirSync(other.cwd, { recursive: true });
t('another agent can’t open this agent’s pages by address', /local network/.test(txt(await call('browser_navigate', { url: ownUrl }, other))));
b.stopBrowser(other.id);

// ---- approvals off: only the project's own pages
state.settings.approvals = 'off';
t('approvals off: a website is refused, saying why', /only opens this project’s own pages/.test(txt(await call('browser_navigate', { url: 'http://93.184.215.14/' }))));
t('…but its own pages open', !(await call('browser_navigate', { url: 'project:/site/index.html' })).isError);
const offClick = await call('browser_click', { element: 'Link', target: 'other' });
t('…and a click that leaves for a website is closed', offClick.isError && /only opens this project’s own pages/.test(txt(offClick)), txt(offClick));
await call('browser_navigate', { url: 'project:/site/index.html' });
t('…and an upload is refused, since no one can be asked', /only opens/.test(txt(await call('browser_file_upload', { paths: [path.join(cwd, 'notes.txt')] }))));
state.settings.approvals = 'risky';
const servedAt = new URL(ownUrl).port;

// ---- the turn ends: the browser goes
const pid = JSON.parse(fs.readFileSync(path.join(cwd, 'started.json'), 'utf8')).pid;
b.stopBrowser(agent.id);
await sleep(200);
let alive = true;
try {
  process.kill(pid, 0);
} catch {
  alive = false;
}
t('stopping the agent closes its browser process', !alive);
const stillServed = await new Promise<boolean>((r) => {
  const q = http.get({ host: '127.0.0.1', port: Number(servedAt), path: '/site/' }, () => r(true));
  q.on('error', () => r(false));
});
t('…and stops serving its pages', !stillServed);

// ---- waiting for a place: a stopped agent's request never starts a browser
const worker = (id: string) => {
  const dir = path.join(home, id);
  fs.mkdirSync(dir, { recursive: true });
  return { ...agent, id, cwd: dir, activity: '' };
};
const [w1, w2, w3, w4] = ['ag_q1', 'ag_q2', 'ag_q3', 'ag_q4'].map(worker);
await call('browser_navigate', { url: 'http://93.184.215.14/' }, w1);
await call('browser_navigate', { url: 'http://93.184.215.14/' }, w2);
const waiting = call('browser_navigate', { url: 'http://93.184.215.14/' }, w3);
const later = call('browser_navigate', { url: 'http://93.184.215.14/' }, w4);
for (let i = 0; i < 100 && !(w3.activity.startsWith('Waiting') && w4.activity.startsWith('Waiting')); i++) await sleep(10);
t('with both places taken, a third agent waits', w3.activity.startsWith('Waiting') && w4.activity.startsWith('Waiting'), w3.activity);
b.stopBrowser(w3.id);
b.stopBrowser(w1.id);
const dropped = await waiting;
await later;
await sleep(200);
t('stopping a waiting agent ends its request without starting a browser', dropped.isError && /stopped/.test(txt(dropped)) && !fs.existsSync(path.join(w3.cwd, 'started.json')), txt(dropped));
t('…and the next agent in line gets the place', fs.existsSync(path.join(w4.cwd, 'started.json')));
b.stopBrowser(w2.id);
b.stopBrowser(w4.id);

// ---- what agents are started with
const { claudeArgs } = await import('./providers.ts');
const base: any = { role: 'worker', prompt: 'x', systemPrompt: 'x', cwd, sessionId: 's', resume: false, autonomy: 'auto', onEvent: () => {}, gate: null };
const cfg = (args: string[]) => (args.includes('--mcp-config') ? args[args.indexOf('--mcp-config') + 1] : '');
const withB = claudeArgs({ ...base, provider: 'claude', browserUrl: 'http://127.0.0.1:1/mcp/browser/x' });
t('a Claude worker given the browser gets it, allowed', cfg(withB).includes('/mcp/browser/') && withB.join(' ').includes('mcp__browser'));
const localB = claudeArgs({ ...base, provider: 'local', localBaseUrl: 'http://localhost:1234', browserUrl: 'http://127.0.0.1:1/mcp/browser/x' });
t('a local worker given the browser gets it too', cfg(localB).includes('/mcp/browser/') && localB.join(' ').includes('mcp__browser'));
t('a worker without it has no browser entry', !cfg(claudeArgs({ ...base, provider: 'claude' })).includes('browser'));
const { browserProxyFor, setBase } = await import('./approvals.ts');
setBase('http://127.0.0.1:4477');
t('Codex agents never get a browser address', browserProxyFor({ ...agent, provider: 'codex' }) === null && !!browserProxyFor(agent));
const approvalsWere = state.settings.approvals;
state.settings.approvals = 'off';
t('with approvals off a worker still gets its browser address (own pages only)', !!browserProxyFor(agent) && b.ownPagesOnly());
state.settings.approvals = approvalsWere;

// ---- Chief's tool: who may give it out
const agents = await import('./agents.ts');
const { callTool } = await import('./tools.ts');
(state.health as any).codex = { installed: true, loggedIn: true, version: '1', detail: '' };
let err = '';
try {
  await callTool('spawn_agent', { name: 'x', prompt: 'x', why_model: 'x', provider: 'codex', browser: true });
} catch (e: any) {
  err = e.message;
}
t('Chief can’t give the browser to a Codex agent', /Codex/.test(err), err);
void agents;

// ---- your Chrome (the Playwright Extension)
const tokenFile = path.join(home, 'browser.json');
let bad = '';
try {
  b.saveToken('not a token > /tmp/x');
} catch (e: any) {
  bad = e.message;
}
t('something that isn’t a token is refused', /doesn’t look like/.test(bad) && !fs.existsSync(tokenFile));
b.saveToken('PLAYWRIGHT_MCP_EXTENSION_TOKEN=abcDEF123_-abcDEF123_-xyz');
t('a pasted token line is saved, private to the user', b.readToken() === 'abcDEF123_-abcDEF123_-xyz' && (fs.statSync(tokenFile).mode & 0o777) === 0o600);
t('a pasted Profile Path becomes the folder name', b.cleanProfile('/Users/alex/Library/Application Support/Google/Chrome/Profile 12') === 'Profile 12');
state.settings.browser = { mode: 'chrome', headed: false, profile: '', connect: 'token' };
t('your-Chrome mode needs the profile', /profile/.test(b.browserProblem() ?? ''));
state.settings.browser.profile = 'Profile 12';
t('…and then it’s ready', b.browserProblem() === null, b.browserProblem());
const me: any = { ...agent, id: 'ag_chrome', name: 'Shopper' };
fs.rmSync(path.join(cwd, 'calls.jsonl'), { force: true });
const look = await answered(call('browser_navigate', { url: 'http://93.184.215.14/' }, me), 'deny');
t(
  'the first visit to a site asks, and a no means it never opens',
  look.asked?.tool === 'browser:chrome-look' && /Open 93\.184\.215\.14 in your Chrome/.test(look.asked.summary) && look.r.isError && !calls().some((c) => c.name === 'browser_navigate'),
  look.asked?.summary,
);
const look2 = await answered(call('browser_navigate', { url: 'http://93.184.215.14/' }, me), 'approve');
t('with a yes it opens', look2.asked?.tool === 'browser:chrome-look' && !look2.r.isError);
const st = JSON.parse(fs.readFileSync(path.join(cwd, 'started.json'), 'utf8'));
t(
  'it connects through the extension, to the chosen profile, in a named tab group',
  ['--extension', '--profile-dir-name', 'Profile 12', '--session-name'].every((f) => st.argv.includes(f)) &&
    !st.argv.includes('--isolated') &&
    !st.argv.includes('--background') &&
    !st.argv.includes('--proxy-server'),
  st.argv,
);
t(
  'the token and Chrome’s location go in its environment only',
  st.env.includes('PLAYWRIGHT_MCP_EXTENSION_TOKEN') && st.env.includes('PLAYWRIGHT_MCP_EXECUTABLE_PATH') && !st.argv.join(' ').includes('abcDEF123'),
);
let lookAlways = '';
const look3 = call('browser_navigate', { url: 'http://93.184.215.15/' }, me);
for (let i = 0; i < 100 && !pending().length; i++) await sleep(10);
try {
  decide(pending()[0].id, 'approve', true);
} catch (e: any) {
  lookAlways = e.message;
}
t('“always allow” isn’t offered in your Chrome', /each job/.test(lookAlways), lookAlways);
decide(pending()[0].id, 'deny');
await look3;
await call('browser_navigate', { url: 'http://93.184.215.14/' }, me);
const k = state.approvals.length;
t('reading a site it may see doesn’t ask again', !(await call('browser_snapshot', {}, me)).isError && state.approvals.length === k);
const act = await answered(call('browser_click', { element: 'Add to cart', target: 'e1' }, me), 'approve');
t('the first click on a site asks “click and type”', act.asked?.tool === 'browser:chrome-act' && /Add to cart/.test(act.asked.summary) && !act.r.isError, act.asked?.summary);
const k2 = state.approvals.length;
t('…then typing there doesn’t ask again', !(await call('browser_type', { element: 'Search', target: 'q', text: 'shoes' }, me)).isError && state.approvals.length === k2);
const pw2 = await answered(call('browser_type', { element: 'Password', target: 'pw', text: 'x' }, me), 'deny');
t('a password field still asks every time', pw2.asked?.tool === 'browser:secret' && pw2.r.isError);
const moved = await answered(call('browser_click', { element: 'Partner link', target: 'other' }, me), 'deny');
t(
  'a click that lands on a new site asks to see it; a no closes it and holds back the page',
  moved.asked?.tool === 'browser:chrome-look' &&
    /93\.184\.216\.34/.test(moved.asked.summary) &&
    moved.r.isError &&
    !/Other/.test(txt(moved.r)) &&
    calls().some((c) => c.name === 'browser_tabs' && c.args.action === 'close'),
  txt(moved.r),
);
b.stopBrowser(me.id);
await sleep(300);
t('at the end of the turn its tabs are closed in your Chrome', calls().filter((c) => c.name === 'browser_tabs' && c.args.action === 'close').length >= 2);
const fresh2 = await answered(call('browser_navigate', { url: 'http://93.184.215.14/' }, me), 'approve');
t('a new turn asks again', fresh2.asked?.tool === 'browser:chrome-look');
b.stopBrowser(me.id);
state.settings.browser = { mode: 'chrome', headed: false, profile: 'Profile 12', connect: 'ask' };
b.clearToken();
t('“ask in Chrome each time” needs no token', b.browserProblem() === null && !fs.existsSync(tokenFile));
state.settings.browser = { mode: 'chrome', headed: false, profile: 'Profile 12', connect: 'token' };
t('“without asking” does', /token/.test(b.browserProblem() ?? ''));
b.saveToken('abcDEF123_-abcDEF123_-xyz');
state.settings.browser.profile = 'Gone';
b.setBrowserCommand([process.execPath, fake], chromeFile, 1500);
const gone = await answered(call('browser_navigate', { url: 'http://93.184.215.14/' }, me), 'approve');
t('a profile that never connects says what to check, not just “no answer”', gone.r.isError && /“Gone” profile .* still exists .*Playwright Extension/.test(txt(gone.r)), txt(gone.r));
b.stopBrowser(me.id);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
