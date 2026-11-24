// Run with: npx tsx server/connectors.test.ts
// Connectors without code per connector: the catalog from ChatGPT apps (through a stand-in Codex
// app-server), claude.ai connectors (a stand-in Claude) and the user's own MCP server (a fake one);
// sorting tools; settings; grants; and the proxy every agent uses, approvals included.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-connectors-test-'));
process.env.CHIEF_HOME = home;
process.env.CHIEF_MOCK = '1';
const bin = path.join(home, 'bin');
fs.mkdirSync(bin);
const calls = path.join(home, 'calls.jsonl');

// ---- stand-in Codex app-server: lists apps and records every tool call
const ann = (ro: boolean, destructive = false) => ({ readOnlyHint: ro, destructiveHint: destructive });
const codexTools = [
  { name: 'airtable.list_bases', description: 'List bases', annotations: ann(true) },
  { name: 'airtable.list_records_for_table', description: 'List records', annotations: ann(true), inputSchema: { type: 'object', properties: { tableId: { type: 'string' } } } },
  { name: 'airtable.create_records_for_table', description: 'Create records', annotations: ann(false) },
  { name: 'airtable.delete_records_for_table', description: 'Delete records', annotations: ann(false, true) },
  { name: 'airtable.list_secrets', description: 'List secrets', annotations: ann(true) },
  { name: 'airtable.delete_base', description: 'Delete a base', annotations: ann(false, true) },
  { name: 'gmail.search_emails', description: 'Search email', annotations: ann(true) },
  { name: 'gmail.send_email', description: 'Send an email', annotations: ann(false) },
  { name: 'plugin_creator.make', description: 'internal', annotations: ann(false) },
];
const servers = [
  { name: 'codex_apps', authStatus: 'bearerToken', tools: Object.fromEntries(codexTools.map((t) => [t.name, t])) },
  { name: 'beehiiv', authStatus: 'oAuth', tools: { list_posts: { name: 'list_posts', description: 'Posts' }, publish_post: { name: 'publish_post', description: 'Publish' } } },
  { name: 'node_repl', authStatus: 'unsupported', tools: { js: { name: 'js' } } },
];
fs.writeFileSync(
  path.join(bin, 'codex'),
  `#!/usr/bin/env node
const rl = require('readline').createInterface({ input: process.stdin });
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
rl.on('line', (l) => {
  const m = JSON.parse(l);
  if (m.id === undefined) return;
  if (m.method === 'initialize') return out({ id: m.id, result: { userAgent: 'fake' } });
  if (m.method === 'mcpServerStatus/list') return out({ id: m.id, result: { data: ${JSON.stringify(servers)}, nextCursor: null } });
  if (m.method === 'thread/start') return out({ id: m.id, result: { thread: { id: 'th_1' } } });
  if (m.method === 'mcpServer/tool/call') {
    require('fs').appendFileSync(${JSON.stringify(calls)}, JSON.stringify(m.params) + '\\n');
    const big = m.params.tool === 'airtable.list_records_for_table' ? 'R'.repeat(20000) : '';
    return out({ id: m.id, result: { content: [{ type: 'text', text: 'ok:' + m.params.tool + big }], isError: false } });
  }
  out({ id: m.id, error: { message: 'unknown ' + m.method } });
});
`,
  { mode: 0o755 },
);
// stand-in Claude: what Claude Code would load (claude.ai connectors)
const claudeTools = [
  'mcp__claude_ai_Airtable__list_bases',
  'mcp__claude_ai_Google_Calendar__list_events',
  'mcp__claude_ai_Google_Calendar__create_event',
  'mcp__claude_ai_Slack__slack_send_message',
  'mcp__claude_ai_Slack__slack_read_channel',
];
const init = { type: 'system', subtype: 'init', mcp_servers: [{ name: 'claude.ai Airtable' }, { name: 'claude.ai Google Calendar' }, { name: 'claude.ai Slack' }], tools: ['Bash', ...claudeTools] };
fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\ncat > /dev/null\necho '${JSON.stringify(init)}'\nsleep 5\n`, { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (f()) return true;
    await sleep(20);
  }
  return false;
};
const throws = async (f: () => unknown) => {
  try {
    await f();
    return '';
  } catch (e: any) {
    return String(e.message);
  }
};
const lastCall = () => {
  const l = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [];
  return l.length ? JSON.parse(l.at(-1)!) : null;
};

const { state } = await import('./store.ts');
state.mock = false; // the hub reads real sources here (stand-ins on PATH); agents stay simulated
const hub = await import('./connectorHub.ts');
const appServer = await import('./appServer.ts');
appServer.setAppServerEnv(process.env);
await import('./approvals.ts'); // hands the hub its approval inbox
const c = await import('./connectors.ts');

// ---- sorting tools
t('a read-only label means it runs', hub.classify('anything', { readOnlyHint: true }) === 'read');
t('a not-read-only label means it asks', hub.classify('list_things', { readOnlyHint: false }) === 'ask');
t('without labels, reading verbs run and the rest ask', hub.classify('search_records') === 'read' && hub.classify('archive_thread') === 'ask' && hub.classify('do_it') === 'ask');
t('secrets are never available, even when labelled read-only', hub.classify('list_secrets', { readOnlyHint: true }) === 'never');
t(
  'deleting a whole base or workspace is never available',
  hub.classify('delete_base') === 'never' && hub.classify('delete_workspace') === 'never' && hub.classify('delete_records_for_table') === 'ask',
);

// ---- the catalog
state.settings.connectors = { email: true, calendar: true, airtable: false } as any;
state.settings.connectorPrefs = {};
await hub.refreshCatalog();
await c.probeClaude(process.env, home);
const cat = (id: string) => state.connectorCatalog.find((x) => x.id === id);
t(
  'ChatGPT apps are found through Codex',
  !!cat('airtable') && !!cat('gmail'),
  state.connectorCatalog.map((x) => x.id),
);
t('a connector on both accounts is reached through Chief (any agent)', cat('airtable')?.route === 'hub' && cat('airtable')!.sources.join() === 'chatgpt,claude', cat('airtable'));
t('one only on Claude is Claude-only', cat('google_calendar')?.route === 'claude' && cat('slack')?.route === 'claude');
t('Codex’s own MCP servers are found too; its internal ones are not', cat('beehiiv')?.sources.join() === 'codex' && !cat('node_repl') && !cat('plugin_creator'));
t('tools are counted by group', JSON.stringify(cat('airtable')?.counts) === '{"read":2,"ask":2,"never":2}', cat('airtable')?.counts);

// ---- settings
t('Gmail and Calendar, on before, carry over as read + changes', cat('gmail')?.mode === 'edit' && cat('google_calendar')?.mode === 'edit');
t('Airtable, off before, stays off; new connectors start off', cat('airtable')?.mode === 'off' && cat('slack')?.mode === 'off' && cat('beehiiv')?.mode === 'off');
t('only connectors that are on count as ready', !state.connectorsReady.includes('airtable') && state.connectorsReady.includes('gmail'));
hub.setPref('airtable', { mode: 'edit' });
hub.setPref('airtable', { tool: 'delete_records_for_table', cls: 'never' });
t(
  'moving a tool changes its group',
  JSON.stringify(cat('airtable')?.counts) === '{"read":2,"ask":1,"never":3}' && hub.toolsOf('airtable').find((x) => x.name === 'delete_records_for_table')?.cls === 'never',
);
hub.setPref('airtable', { tool: 'delete_records_for_table', cls: null });
t('… and back', JSON.stringify(cat('airtable')?.counts) === '{"read":2,"ask":2,"never":2}');

// ---- grants
t('old grant names still work', hub.normalizeAccess('email') === 'gmail:read' && hub.normalizeAccess('edit_airtable') === 'airtable:edit' && hub.normalizeAccess('notion:edit') === 'notion:edit');
t('a connector that’s off can’t be granted', /switched off/.test(hub.grantProblem('slack:read', true)));
hub.setPref('beehiiv', { mode: 'read' });
t('read-only can’t be granted changes', /read only/.test(hub.grantProblem('beehiiv:edit', true)));
t('changes need approvals on', /approvals/.test(hub.grantProblem('airtable:edit', false)) && hub.grantProblem('airtable:edit', true) === '');
t(
  'Claude-only grants are told apart',
  hub
    .claudeOnlyGrants(['google_calendar:read', 'airtable:read'])
    .map((g) => g.id)
    .join() === 'google_calendar',
);

// ---- Claude agents with a Claude-only connector
const flags = c.claudeConnectorArgs({ connectors: {} }, ['google_calendar:edit']);
const deny = flags.args[flags.args.indexOf('--disallowedTools') + 1]?.split(',') ?? [];
t(
  'Calendar (Claude-only): reading allowed, changing left to ask',
  flags.allowed.includes('mcp__claude_ai_Google_Calendar__list_events') &&
    !flags.allowed.includes('mcp__claude_ai_Google_Calendar__create_event') &&
    !deny.includes('mcp__claude_ai_Google_Calendar__create_event'),
);
t('… and other claude.ai connectors are switched off', deny.includes('mcp__claude_ai_Slack') && deny.includes('mcp__claude_ai_Airtable'));
const viaHub = c.claudeConnectorArgs({ connectors: {} }, ['airtable:read']);
t('Airtable comes through Chief, so no claude.ai connector loads', viaHub.args.includes('--strict-mcp-config'));

// ---- the proxy every agent uses
const { askUser } = await import('./approvals.ts');
void askUser;
const agent: any = { id: 'ag_c', role: 'worker', name: 'Worker', provider: 'codex', cwd: home, activity: '' };
state.agents.push(agent);
const rpc = (access: string[], method: string, params: any = {}) => hub.connectorRpc(agent, access, { jsonrpc: '2.0', id: 1, method, params }) as Promise<any>;
const names = (await rpc(['airtable:read'], 'tools/list')).result.tools.map((x: any) => x.name);
t('read grant: only reading tools are listed', names.join() === 'airtable__list_bases,airtable__list_records_for_table', names);
const all = (await rpc(['airtable:edit'], 'tools/list')).result.tools.map((x: any) => x.name);
t('edit grant: changes are listed too, never-tools are not', all.includes('airtable__create_records_for_table') && !all.some((n: string) => /secrets|delete_base/.test(n)), all);
const r1 = (await rpc(['airtable:read'], 'tools/call', { name: 'airtable__list_bases', arguments: {} })).result;
t('a Codex agent reads Airtable through Chief', r1.content[0].text === 'ok:airtable.list_bases' && lastCall()?.server === 'codex_apps', r1);
const r2 = (await rpc(['airtable:read'], 'tools/call', { name: 'airtable__create_records_for_table', arguments: {} })).result;
t('a change it wasn’t granted is refused', r2.isError && /isn’t available/.test(r2.content[0].text));
agent.provider = 'local';
const r3 = (await rpc(['airtable:read'], 'tools/call', { name: 'airtable__list_records_for_table', arguments: { tableId: 'tblX' } })).result;
t('a local agent gets big results cut to fit', r3.content[0].text.length < 6300 && /characters cut/.test(r3.content[0].text), r3.content[0].text.length);
agent.provider = 'codex';

// A change waits for the OK, and runs with the user's edit.
const pending = rpc(['airtable:edit'], 'tools/call', { name: 'airtable__create_records_for_table', arguments: { baseId: 'appA', tableId: 'tblB', records: [{ fields: { fldName: 'Alex' } }] } });
await until(() => state.approvals.some((a) => a.status === 'pending'));
const ap = state.approvals.find((a) => a.status === 'pending')!;
t('a change waits in the approval inbox, said plainly', /^Add 1 record to Airtable table tblB/.test(ap.summary) && ap.tool === 'connector:airtable:create_records_for_table', ap.summary);
const { decide } = await import('./approvals.ts');
t('“always allow” isn’t offered for connector changes', /needs its own OK/.test(await throws(() => decide(ap.id, 'approve', true))));
decide(ap.id, 'approve', false, '', { baseId: 'appA', tableId: 'tblB', records: [{ fields: { fldName: 'Sam' } }] });
const r4 = (await pending).result;
t('it runs with the edited input', JSON.stringify(lastCall()?.arguments).includes('Sam') && !JSON.stringify(lastCall()?.arguments).includes('Alex'), lastCall());
t('… and the agent is told what changed', /changed this step before approving it/.test(r4.content[0].text), r4.content[0].text.slice(0, 120));
const declined = rpc(['gmail:edit'], 'tools/call', { name: 'gmail__send_email', arguments: { to: 'x@example.com' } });
await until(() => state.approvals.some((a) => a.status === 'pending'));
decide(state.approvals.find((a) => a.status === 'pending')!.id, 'deny');
const r5 = (await declined).result;
t('a declined change isn’t made', r5.isError && /declined/.test(r5.content[0].text) && lastCall()?.tool !== 'gmail.send_email');

// ---- when Claude is out: only Claude-only connector work waits
const { fallbackFor } = await import('./limits.ts');
const ready = { installed: true, loggedIn: true, version: '', detail: '' };
state.health = { claude: ready, codex: ready, local: ready } as any;
state.settings.fallback = 'cloud' as any;
state.limits = {} as any;
t('an agent with Airtable (through Chief) moves to Codex', fallbackFor({ role: 'worker', access: ['airtable:edit'] } as any, 'claude') === 'codex');
t('one with Calendar (Claude-only) waits for Claude', fallbackFor({ role: 'worker', access: ['google_calendar:read'] } as any, 'claude') === null);

// ---- what Chief is told
const { snapshot } = await import('./prompts.ts');
const pm: any = state.agents.find((a) => a.role === 'pm') ?? (state.agents.push({ id: 'pm', role: 'pm', name: 'Chief', provider: 'claude' } as any), state.agents.at(-1));
let snap = snapshot(state);
t(
  'status lists connectors with ids and Claude-only ones',
  /connectors: .*airtable \(Airtable: read \+ changes via a worker with "airtable:edit"\)/.test(snap) && /google_calendar \(Google Calendar: .*Claude only\)/.test(snap),
  snap.split('\n').find((l) => l.startsWith('connectors:')),
);
pm.provider = 'codex';
snap = snapshot(state);
const warn = snap.split('\n').find((l) => l.startsWith('SOME CONNECTORS ARE OFF')) ?? '';
t('Chief on Codex: only the Claude-only ones are off', /Google Calendar only works on Claude/.test(warn) && /other connectors work as usual/.test(warn) && !/Airtable/.test(warn), warn);
pm.provider = 'claude';

// ---- your own MCP server
let seenAuth = '';
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    seenAuth = String(req.headers.authorization ?? '');
    const m = JSON.parse(raw);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 's1' });
    if (m.id === undefined) return void res.end();
    const r = (result: unknown) => res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
    if (m.method === 'initialize') return r({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
    if (m.method === 'tools/list')
      return r({
        tools: [
          { name: 'search_wiki', description: 'Search', annotations: { readOnlyHint: true } },
          { name: 'edit_page', description: 'Edit' },
        ],
      });
    if (m.method === 'tools/call') return r({ content: [{ type: 'text', text: `wiki:${m.params.name}` }] });
    r({});
  });
});
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${(fake.address() as any).port}/mcp`;
const added = await hub.addCustomServer({ name: 'Company Wiki', url, token: 'tok_123' });
t('your own server is added with its tools', added.tools === 2 && cat('company_wiki')?.sources.join() === 'custom' && cat('company_wiki')?.route === 'hub', added);
t('… and starts off', cat('company_wiki')?.mode === 'off');
t('the token isn’t shown anywhere in Chief’s state', !JSON.stringify(state).includes('tok_123'));
hub.setPref('company_wiki', { mode: 'read' });
const r6 = (await rpc(['company_wiki:read'], 'tools/call', { name: 'company_wiki__search_wiki', arguments: { q: 'x' } })).result;
t('an agent reads it through Chief, with the token', r6.content[0].text === 'wiki:search_wiki' && seenAuth === 'Bearer tok_123', { r6, seenAuth });
t('a bad address is refused', /https/.test(await throws(() => hub.addCustomServer({ name: 'X', url: 'http://example.com/mcp' }))));
hub.removeCustomServer(cat('company_wiki')!.customId!);
t('removing it takes it out of the list', !cat('company_wiki'));
fake.close();

// ---- a look that finds no claude.ai connectors doesn't take away a list the same account had
{
  const had = { servers: ['claude_ai_Gmail', 'chief'], tools: [], at: 1, account: 'org:alex@example.com' };
  const none = { servers: ['chief'] };
  t('a list that suddenly empties is kept', c.keepLast(had, none, 'org:alex@example.com'));
  t('… however many looks find none', c.keepLast(had, none, 'org:alex@example.com'));
  t('… and when Claude Code can’t say who’s signed in', c.keepLast(had, none, null));
  t('signing out takes it away', !c.keepLast(had, none, ''));
  t('another account takes it away', !c.keepLast(had, none, 'org:sam@example.com'));
  t('a look that finds them is used', !c.keepLast(had, { servers: ['claude_ai_Gmail', 'claude_ai_Notion'] }, 'org:alex@example.com'));
  t('the first look is used as it is', !c.keepLast(null, none, 'org:alex@example.com'));

  // takeLook keeps the list in a file, so a restart of Chief (a new version, say) doesn't lose it.
  const r1 = c.takeLook({ servers: ['claude_ai_Gmail'], tools: ['mcp__claude_ai_Gmail__search'] }, 'org:alex@example.com');
  const r2 = c.takeLook({ servers: [], tools: [] }, 'org:alex@example.com');
  t('a look that finds them, then one that finds none: kept', r1.found === 1 && !r1.kept && r2.found === 0 && r2.kept);
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.CHIEF_HOME!, 'claude-connectors.json'), 'utf8'));
  t('the list is saved', saved.servers.join() === 'claude_ai_Gmail' && saved.account === 'org:alex@example.com', saved);
  const after = execFileSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '-e',
      "import('./server/connectors.ts').then(async () => { console.log('CAT=' + JSON.stringify((await import('./server/store.ts')).state.connectorCatalog.map((x) => x.name))); process.exit(0); })",
    ],
    {
      env: { ...process.env, CHIEF_MOCK: '' },
      encoding: 'utf8',
    },
  );
  t('after a restart, Settings lists it again before any look', /Gmail/.test(/CAT=(.*)/.exec(after)?.[1] ?? ''), after.trim().slice(-200));
  const r3 = c.takeLook({ servers: [], tools: [] }, '');
  t('after signing out, the list goes', !r3.kept && !JSON.parse(fs.readFileSync(path.join(process.env.CHIEF_HOME!, 'claude-connectors.json'), 'utf8')).servers.length);
}

// ---- Codex not installed is fine, not an error
t('a missing Codex counts as not installed', hub.notInstalled("Couldn't start Codex: spawn codex ENOENT"));
t('other Codex problems still show', !hub.notInstalled('Codex app server timed out'));

appServer.stopAppServer();
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
