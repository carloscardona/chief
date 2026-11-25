// A web browser for Chief's agents: Microsoft's Playwright MCP, one per agent, started by Chief with
// a fresh, signed-out Chrome profile that's thrown away when the agent's turn ends. Agents never
// talk to it directly: they get Chief's proxy at /mcp/browser/<agent token>, which checks every call
// (policy.ts › browserCheck), asks the user where needed, and after each call looks at where every
// tab ended up and closes any that reached this Mac or the local network (Chief's own window
// among them). Playwright MCP says itself that it isn't a security boundary, so this is the boundary.
import { spawn, type ChildProcess } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type express from 'express';
import type { Agent } from '../shared/types.ts';
import { agentForToken, askUser } from './approvals.ts';
import { browserCheck, browserFileProblem, browserUrlProblem, BROWSER_TOOLS, ruleKey } from './policy.ts';
import { changed, state } from './store.ts';
import { isPrivate } from './web.ts';

/** The Playwright MCP command, next to Chief's server (the repo, or app/ in the Mac app). */
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', '@playwright', 'mcp', 'cli.js');
export const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
/** At most this many agents use a browser at once; the others wait their turn. */
const MAX_BROWSERS = 2;
const CALL_TIMEOUT = 120_000;
/** How much of a page's snapshot goes back to the agent (local models get less). */
const SNAPSHOT_CHARS = 20_000;
const SNAPSHOT_CHARS_LOCAL = 6_000;

let command: () => string[] = () => [process.execPath, CLI];
let chromePath = CHROME;
/** Tests: a stand-in for Playwright MCP, and for Chrome being installed. */
export function setBrowserCommand(cmd: string[] | null, chrome?: string) {
  command = cmd ? () => cmd : () => [process.execPath, CLI];
  chromePath = chrome ?? CHROME;
  toolsCache = null;
}

/** Why agents can't have a browser right now, or null when they can. */
export function browserProblem(): string | null {
  if (state.mock) return 'The browser isn’t available in demo mode.';
  if (state.settings.browser?.mode !== 'fresh') return 'The browser for agents is off. The user can turn it on in Settings › Browser.';
  if (state.settings.approvals === 'off') return 'The browser needs approvals on (typing into websites and uploads wait for the user’s yes), and they are off in Settings.';
  if (!fs.existsSync(chromePath)) return 'The browser needs Google Chrome, which isn’t installed on this Mac.';
  if (command()[1] === CLI && !fs.existsSync(CLI)) return 'The browser part of Chief is missing (@playwright/mcp). Reinstall Chief.';
  return null;
}

// ── One Playwright MCP process ───────────────────────────────────────────────

class Session {
  private child: ChildProcess;
  private buf = '';
  private next = 0;
  private waits = new Map<number, (m: any) => void>();
  private err = '';
  dead = false;
  ready: Promise<void>;

  constructor(
    readonly cwd: string,
    headed: boolean,
  ) {
    const port = process.env.PORT || '4477';
    // Chief's own window, as a second fence behind the check after every call.
    const own = ['http://127.0.0.1', 'http://localhost', 'http://[::1]'].map((h) => `${h}:${port}`).join(';');
    const [bin, ...pre] = command();
    const args = [...pre, '--isolated', '--browser', 'chrome', ...(headed ? [] : ['--headless']), '--no-webmcp', '--output-dir', path.join(cwd, '.browser'), '--blocked-origins', own];
    // Nothing of Chief's environment (keys, tokens) reaches it.
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, LANG: process.env.LANG ?? 'en_US.UTF-8' };
    this.child = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdout!.on('data', (d) => this.read(String(d)));
    this.child.stderr!.on('data', (d) => (this.err = (this.err + d).slice(-2000)));
    this.child.on('exit', () => {
      this.dead = true;
      for (const w of this.waits.values()) w({ error: { message: `The browser stopped. ${this.err.trim().split('\n').slice(-2).join(' ')}`.trim() } });
      this.waits.clear();
    });
    this.child.on('error', (e) => (this.err += String(e?.message ?? e)));
    this.ready = this.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'chief', version: '1' } }).then(() =>
      this.send({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    );
  }

  private read(chunk: string) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      try {
        const m = JSON.parse(line);
        const w = m.id !== undefined && this.waits.get(m.id);
        if (w) {
          this.waits.delete(m.id);
          w(m);
        }
      } catch {
        /* not a message */
      }
    }
  }
  private send(m: object) {
    if (!this.dead) this.child.stdin!.write(JSON.stringify(m) + '\n');
  }
  rpc(method: string, params: object, timeout = CALL_TIMEOUT): Promise<any> {
    if (this.dead) return Promise.reject(new Error('The browser stopped.'));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.waits.delete(id);
        reject(new Error('The browser didn’t answer in time.'));
      }, timeout);
      this.waits.set(id, (m) => {
        clearTimeout(t);
        if (m.error) reject(new Error(String(m.error.message ?? 'The browser refused.')));
        else resolve(m.result);
      });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }
  async call(name: string, args: object): Promise<any> {
    await this.ready;
    return this.rpc('tools/call', { name, arguments: args });
  }
  stop() {
    this.dead = true;
    try {
      this.child.stdin!.end();
      this.child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
  }
}

const sessions = new Map<string, Session>();
/** Agents waiting for one of the MAX_BROWSERS places. */
const queue: (() => void)[] = [];
/** Websites each agent may type into this turn (the user said yes once). */
const grants = new Map<string, Set<string>>();

async function sessionFor(agent: Agent): Promise<Session> {
  const have = sessions.get(agent.id);
  if (have && !have.dead) return have;
  if (have) sessions.delete(agent.id);
  if (sessions.size >= MAX_BROWSERS) {
    const before = agent.activity;
    agent.activity = 'Waiting for the browser (other agents are using it)…';
    changed();
    await new Promise<void>((r) => queue.push(r));
    if (agent.activity.startsWith('Waiting for the browser')) agent.activity = before;
    changed();
  }
  const s = new Session(agent.cwd, !!state.settings.browser?.headed);
  sessions.set(agent.id, s);
  await s.ready;
  return s;
}

/** The agent's turn ended or it was stopped: close its browser (and everything in it). */
export function stopBrowser(agentId: string) {
  grants.delete(agentId);
  const s = sessions.get(agentId);
  if (!s) return;
  sessions.delete(agentId);
  s.stop();
  queue.shift()?.();
}
process.on('exit', () => {
  for (const s of sessions.values()) s.stop();
});

// ── Addresses ────────────────────────────────────────────────────────────────

const hostVerdicts = new Map<string, { bad: boolean; at: number }>();
/** Why the browser may not open (or stay on) this address, or null. Looks the name up, so a
 *  public-looking name that points at this Mac or the home network is caught too. */
export async function addressProblem(raw: string, allowBlank = false): Promise<string | null> {
  const p = browserUrlProblem(raw, allowBlank);
  if (p || raw === 'about:blank' || raw === '') return p;
  const host = new URL(raw).hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return isPrivate(host) ? 'Pages on this Mac or the local network can’t be opened' : null;
  const known = hostVerdicts.get(host);
  if (known && Date.now() - known.at < 60_000) return known.bad ? `${host} points to this Mac or the local network` : null;
  let bad = false;
  try {
    bad = (await dns.lookup(host, { all: true })).some((a) => isPrivate(a.address));
  } catch {
    // Unknown names fail in the browser itself.
  }
  hostVerdicts.set(host, { bad, at: Date.now() });
  return bad ? `${host} points to this Mac or the local network` : null;
}

/** "- 0: (current) [Title](https://…)" lines from browser_tabs. */
export function parseTabs(text: string): { index: number; url: string; current: boolean }[] {
  const out: { index: number; url: string; current: boolean }[] = [];
  for (const line of text.split('\n')) {
    const m = /^- (\d+): (\(current\) )?\[.*\]\((.*)\)\s*$/.exec(line.trim());
    if (m) out.push({ index: Number(m[1]), current: !!m[2], url: m[3] });
  }
  return out;
}

const textOf = (r: any): string =>
  Array.isArray(r?.content)
    ? r.content
        .filter((c: any) => c?.type === 'text')
        .map((c: any) => c.text)
        .join('\n')
    : '';
const fail = (text: string) => ({ content: [{ type: 'text', text }], isError: true });

/** After every call: close any tab on a local address (a redirect, a click, a script). */
async function fenceTabs(s: Session): Promise<string | null> {
  const tabs = parseTabs(textOf(await s.call('browser_tabs', { action: 'list' })));
  const bad: { index: number; url: string; why: string }[] = [];
  for (const t of tabs) {
    if (t.url.startsWith('chrome-error://')) continue;
    const why = await addressProblem(t.url, true);
    if (why) bad.push({ ...t, why });
  }
  for (const t of bad.sort((a, b) => b.index - a.index)) await s.call('browser_tabs', { action: 'close', index: t.index }).catch(() => {});
  return bad.length ? `Chief closed ${bad.map((t) => t.url).join(', ')}: ${bad[0].why}.` : null;
}

/** The current page's website, for asking "type into …?". */
async function currentSite(s: Session): Promise<string> {
  const tabs = parseTabs(textOf(await s.call('browser_tabs', { action: 'list' })));
  const cur = tabs.find((t) => t.current) ?? tabs[0];
  try {
    return new URL(cur?.url ?? '').hostname || 'this page';
  } catch {
    return 'this page';
  }
}

/** Is this field a password or card field? Chief checks it itself; the snapshot calls both "textbox". */
const PROBE = '(el) => [el.type, el.autocomplete].join(" ")';
async function secretField(s: Session, target: string): Promise<boolean> {
  try {
    const t = textOf(await s.call('browser_evaluate', { target, function: PROBE }));
    return /password|cc-(number|csc|exp)|current-password|new-password/i.test(t);
  } catch {
    return false;
  }
}

/** Playwright saves most snapshots to a file; put it back in the result so every model sees it. */
function inlineSnapshot(r: any, cwd: string, local: boolean): any {
  if (!Array.isArray(r?.content)) return r;
  const max = local ? SNAPSHOT_CHARS_LOCAL : SNAPSHOT_CHARS;
  return {
    ...r,
    content: r.content.map((c: any) => {
      if (c?.type !== 'text') return c;
      return {
        ...c,
        text: String(c.text).replace(/- \[Snapshot\]\(([^)]+\.yml)\)/g, (whole: string, file: string) => {
          const full = path.resolve(cwd, file);
          if (browserFileProblem(full, cwd)) return whole;
          try {
            const snap = fs.readFileSync(full, 'utf8');
            return '```yaml\n' + (snap.length > max ? snap.slice(0, max) + `\n… (cut; the full snapshot is in ${file})` : snap) + '\n```';
          } catch {
            return whole;
          }
        }),
      };
    }),
  };
}

// ── The agent's tool calls ───────────────────────────────────────────────────

const careful = () => state.settings.autonomy === 'edits';

/** Ask once per website per job (or never again, with "always allow" in the project). `tool` is
 *  browser:type (typing) or browser:act (clicking, in Careful mode): a yes to one isn't a yes to the other. */
async function okForSite(agent: Agent, tool: 'browser:type' | 'browser:act', site: string, what: string, reason: string, input: object): Promise<string | null> {
  const mine = grants.get(agent.id) ?? new Set<string>();
  const project = state.projects.find((p) => p.id === agent.projectId);
  if (mine.has(`${tool} ${site}`) || project?.allowRules?.includes(ruleKey(tool, { site }))) return null;
  const r = await askUser(agent, { tool, summary: `${what} on ${site}`, reason, input: { site, ...input } });
  if (!r.allow) return r.message ?? 'The user didn’t approve this, so it wasn’t done.';
  mine.add(`${tool} ${site}`);
  grants.set(agent.id, mine);
  return null;
}

/** One tools/call from an agent. */
export async function browserCall(agent: Agent, name: string, args: any): Promise<object> {
  const problem = browserProblem();
  if (problem) return fail(problem);
  if (!agent.browser) return fail('This agent wasn’t given the browser.');
  args = args && typeof args === 'object' ? { ...args } : {};
  const v = browserCheck(name, args, careful());
  if (v.need === 'block') return fail(`${v.reason}.`);

  // Where it may go, and which files it may touch.
  if (name === 'browser_navigate' || (name === 'browser_tabs' && args.action === 'new' && args.url)) {
    const why = await addressProblem(String(args.url ?? ''));
    if (why) return fail(`${why}.`);
  }
  const fileWhy = browserFileProblem(String(args.filename ?? ''), agent.cwd);
  if (fileWhy) return fail(`${fileWhy}.`);
  for (const p of Array.isArray(args.paths) ? args.paths : []) {
    const why = browserFileProblem(String(p), agent.cwd);
    if (why) return fail(`${why}: only files in the project folder can be uploaded.`);
  }

  let s: Session;
  try {
    s = await sessionFor(agent);
  } catch (e: any) {
    stopBrowser(agent.id);
    return fail(`The browser didn’t start: ${e?.message ?? e}`);
  }

  try {
    // What needs the user's OK.
    const targets: string[] =
      name === 'browser_fill_form' ? (args.fields ?? []).filter((f: any) => f?.type === 'textbox').map((f: any) => String(f.target)) : name === 'browser_type' ? [String(args.target ?? '')] : [];
    let secret = false;
    for (const t of targets) if (t && (await secretField(s, t))) secret = true;
    const site = v.need === 'free' ? '' : await currentSite(s);
    if (secret) {
      const r = await askUser(agent, {
        tool: 'browser:secret',
        summary: `Type into a password or card field on ${site}`,
        reason: 'It’s a password or payment field',
        input: { site, field: args.element ?? targets.join(', ') },
      });
      if (!r.allow) return fail(r.message ?? 'The user didn’t approve this, so it wasn’t done.');
    } else if (v.need === 'each') {
      const files = (args.paths ?? []).map((p: string) => path.basename(String(p))).join(', ');
      const r = await askUser(agent, { tool: 'browser:upload', summary: `Upload ${files || 'a file'} to ${site}`, reason: v.reason, input: { site, paths: args.paths ?? [] } });
      if (!r.allow) return fail(r.message ?? 'The user didn’t approve this, so it wasn’t done.');
    } else if (v.need === 'site') {
      const typing = name === 'browser_type' || name === 'browser_fill_form' || name === 'browser_drop';
      const denied = await okForSite(
        agent,
        typing ? 'browser:type' : 'browser:act',
        site,
        typing ? 'Type into web pages' : 'Click and choose things',
        v.reason,
        typing ? { text: name === 'browser_type' ? args.text : (args.fields ?? []).map((f: any) => `${f.name}: ${f.value}`).join('; ') } : { action: args.element ?? name },
      );
      if (denied) return fail(denied);
    }

    const r = await s.call(name, args);
    const fenced = await fenceTabs(s).catch(() => null);
    if (fenced) return fail(fenced);
    return inlineSnapshot(r, agent.cwd, agent.provider === 'local');
  } catch (e: any) {
    if (s.dead) stopBrowser(agent.id);
    return fail(String(e?.message ?? e));
  }
}

// ── The MCP endpoint ─────────────────────────────────────────────────────────

let toolsCache: any[] | null = null;
/** The tools agents are offered, as Playwright MCP describes them (asked once, from a short-lived copy). */
async function tools(cwd: string): Promise<any[]> {
  if (toolsCache) return toolsCache;
  const s = new Session(cwd, false);
  try {
    await s.ready;
    const r = await s.rpc('tools/list', {});
    toolsCache = (r?.tools ?? [])
      .filter((t: any) => BROWSER_TOOLS.has(String(t?.name)))
      .map((t: any) => {
        const asks = ['browser_type', 'browser_fill_form', 'browser_drop', 'browser_file_upload'].includes(t.name);
        return { ...t, description: `${t.description ?? ''}${asks ? ' (May wait for the user’s OK in Chief.)' : ''}`.trim() };
      });
    return toolsCache!;
  } finally {
    s.stop();
  }
}

/** /mcp/browser/<agent token>. */
export async function browserRpc(agent: Agent, msg: any): Promise<object | null> {
  if (msg?.id === undefined) return null;
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result });
  try {
    switch (msg.method) {
      case 'initialize':
        return reply({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'browser (through Chief)', version: '1.0' } });
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: browserProblem() || !agent.browser ? [] : await tools(agent.cwd) });
      case 'tools/call':
        return reply(await browserCall(agent, String(msg.params?.name ?? ''), msg.params?.arguments ?? {}));
      default:
        return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
    }
  } catch (e: any) {
    return { jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: String(e?.message ?? e).slice(0, 600) } };
  }
}

/** For Settings › Browser. */
export const browserStatus = () => ({ chrome: fs.existsSync(chromePath), problem: browserProblem(), running: sessions.size });

/** The agent endpoint and Settings › Browser's status. (Requests from other devices never reach
 *  /mcp/: index.ts turns them away first.) */
export function mountBrowser(app: express.Express) {
  app.all('/mcp/browser/:token', async (req, res) => {
    const agent = agentForToken(req.params.token);
    if (!agent || !agent.browser) return void res.status(404).end();
    if (req.method !== 'POST') return void res.status(405).set('Allow', 'POST').end();
    const out = await browserRpc(agent, req.body ?? {});
    return void (out ? res.json(out) : res.status(202).end());
  });
  app.get('/api/browser', (_req, res) => void res.json(browserStatus()));
}
