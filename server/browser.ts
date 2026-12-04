// A web browser for Chief's agents: Microsoft's Playwright MCP, one per agent, started by Chief.
// Fresh mode: a signed-out Chrome profile that's thrown away when the agent's turn ends. Your-Chrome
// mode: the user's own Chrome, signed in as them, through Microsoft's Playwright Extension; each
// website asks the first time an agent looks at it, and again before it acts there. Agents never
// talk to it directly: they get Chief's proxy at /mcp/browser/<agent token>, which checks every call
// (policy.ts › browserCheck), asks the user where needed, and after each call looks at where every
// tab ended up and closes any that reached this Mac or the local network (Chief's own window
// among them). Playwright MCP says itself that it isn't a security boundary, so this is the boundary.
// The fresh browser also reaches the web only through Chief's proxy (browserProxy.ts), which refuses
// every request to this Mac or the local network before it's sent, not just the tab it ends up in.
// The one exception is the agent's own project folder, which Chief serves itself to that agent's
// browser only (browserPreview.ts), so it can look at pages it built. With approvals off, nothing
// can ask the user, so the browser opens only those pages.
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
import { changed, HOME, state } from './store.ts';
import { isPrivate } from './web.ts';
import { startProxy } from './browserProxy.ts';
import { isOwnPage, previewPort, projectAddress, stopPreview } from './browserPreview.ts';

/** The Playwright MCP command, next to Chief's server (the repo, or app/ in the Mac app). */
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', '@playwright', 'mcp', 'cli.js');
export const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
/** At most this many agents use a browser at once; the others wait their turn. */
const MAX_BROWSERS = 2;
let callTimeout = 120_000;
/** How much of a page's snapshot goes back to the agent (local models get less). */
const SNAPSHOT_CHARS = 20_000;
const SNAPSHOT_CHARS_LOCAL = 6_000;

let command: () => string[] = () => [process.execPath, CLI];
let chromePath = CHROME;
/** Tests: a stand-in for Playwright MCP, for Chrome being installed, and a shorter wait. */
export function setBrowserCommand(cmd: string[] | null, chrome?: string, timeout = 120_000) {
  command = cmd ? () => cmd : () => [process.execPath, CLI];
  chromePath = chrome ?? CHROME;
  callTimeout = timeout;
  toolsCache = null;
}

// ── Your Chrome: the extension's token and the profile ───────────────────────

const TOKEN_FILE = path.join(HOME, 'browser.json');
/** The Playwright Extension's token, if the user saved one. Only the server reads it. */
export function readToken(): string {
  try {
    return String(JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')).token ?? '');
  } catch {
    return '';
  }
}
/** Save the token from the extension's Manage clients page. A pasted
 *  "PLAYWRIGHT_MCP_EXTENSION_TOKEN=…" line is fine; anything else that doesn't look like one isn't. */
export function saveToken(raw: unknown) {
  const token = String(raw ?? '')
    .trim()
    .replace(/^PLAYWRIGHT_MCP_EXTENSION_TOKEN\s*=\s*/, '')
    .replace(/^["']|["']$/g, '');
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) throw new Error('That doesn’t look like the extension’s token. Copy it again from the Playwright Extension’s Manage clients page.');
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(TOKEN_FILE, JSON.stringify({ token }), { mode: 0o600 });
  fs.chmodSync(TOKEN_FILE, 0o600);
}
export const clearToken = () => fs.rmSync(TOKEN_FILE, { force: true });

/** A Chrome profile's folder name ("Default", "Profile 12"). A pasted Profile Path from
 *  chrome://version is cut down to its last part. */
export function cleanProfile(raw: unknown): string {
  const name = path.basename(String(raw ?? '').trim());
  if (name && !/^[\w .()-]{1,64}$/.test(name)) throw new Error('The profile should be a folder name like “Profile 12” (the last part of Profile Path in chrome://version).');
  return name;
}

const mode = () => state.settings.browser?.mode ?? 'off';

/** Why agents can't have a browser right now, or null when they can. */
export function browserProblem(): string | null {
  if (state.mock) return 'The browser isn’t available in demo mode.';
  const b = state.settings.browser;
  if (b?.mode !== 'fresh' && b?.mode !== 'chrome') return 'The browser for agents is off. The user can turn it on in Settings › Browser.';
  if (!fs.existsSync(chromePath)) return 'The browser needs Google Chrome, which isn’t installed on this Mac.';
  if (b.mode === 'chrome' && !b.profile) return 'Your-Chrome mode needs the Chrome profile to use, in Settings › Browser.';
  if (b.mode === 'chrome' && b.connect === 'token' && !readToken()) return 'Your-Chrome mode needs the Playwright Extension’s token, in Settings › Browser.';
  if (command()[1] === CLI && !fs.existsSync(CLI)) return 'The browser part of Chief is missing (@playwright/mcp). Reinstall Chief.';
  return null;
}

/** Approvals off: nothing can ask the user, so the browser opens only the agent's own pages. */
export const ownPagesOnly = () => state.settings.approvals === 'off';
const ONLY_OWN = 'With approvals off, the browser only opens this project’s own pages (project:/index.html and the like); websites need approvals on in Settings › Safety';

// ── One Playwright MCP process ───────────────────────────────────────────────

class Session {
  private child: ChildProcess;
  private buf = '';
  private next = 0;
  private waits = new Map<number, (m: any) => void>();
  private err = '';
  /** Whether a tool call has come back yet: with your Chrome, the first one waits for the extension. */
  private answered = false;
  dead = false;
  ready: Promise<void>;

  /** `chrome`: connect to the user's own Chrome (the profile, and the token unless they approve
   *  each connection in Chrome); otherwise a fresh, isolated one. */
  constructor(
    readonly cwd: string,
    headed: boolean,
    readonly chrome?: { profile: string; token: string; name: string },
    proxy?: string,
  ) {
    const port = process.env.PORT || '4477';
    // Chief's own window, as a second fence behind the check after every call.
    const own = ['http://127.0.0.1', 'http://localhost', 'http://[::1]'].map((h) => `${h}:${port}`).join(';');
    const [bin, ...pre] = command();
    // Not --background with the extension: the spike showed clicks time out in tabs that aren't in front.
    const how = chrome
      ? ['--extension', '--profile-dir-name', chrome.profile, '--session-name', `Chief · ${chrome.name}`.slice(0, 60)]
      : ['--isolated', '--browser', 'chrome', ...(headed ? [] : ['--headless']), '--proxy-server', proxy!, '--proxy-bypass', '<-loopback>'];
    const args = [...pre, ...how, '--no-webmcp', '--output-dir', path.join(cwd, '.browser'), '--blocked-origins', own];
    // Nothing of Chief's environment (keys, tokens) reaches it. With the extension: where Chrome is
    // (Playwright can't read Chrome's settings folder to find it; macOS protects it), and the token.
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, LANG: process.env.LANG ?? 'en_US.UTF-8' };
    if (chrome) {
      env.PLAYWRIGHT_MCP_EXECUTABLE_PATH = chromePath;
      if (chrome.token) env.PLAYWRIGHT_MCP_EXTENSION_TOKEN = chrome.token;
    }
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
  rpc(method: string, params: object, timeout = callTimeout): Promise<any> {
    if (this.dead) return Promise.reject(new Error('The browser stopped.'));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.waits.delete(id);
        // A first call that never comes back from your Chrome is nearly always the setup, not the page.
        reject(new Error(this.chrome && !this.answered ? notConnected(this.chrome) : 'The browser didn’t answer in time.'));
      }, timeout);
      this.waits.set(id, (m) => {
        clearTimeout(t);
        if (method === 'tools/call') this.answered = true;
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
  /** Close every tab this connection opened (your-Chrome mode, at the end of a turn). */
  async closeTabs() {
    try {
      const tabs = parseTabs(textOf(await this.rpc('tools/call', { name: 'browser_tabs', arguments: { action: 'list' } }, 5000)));
      for (const t of tabs.sort((a, b) => b.index - a.index)) await this.rpc('tools/call', { name: 'browser_tabs', arguments: { action: 'close', index: t.index } }, 5000).catch(() => {});
    } catch {
      /* gone already */
    }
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

/** What to check when the extension never answers: a wrong or deleted profile opens a new, empty
 *  one without the extension, so nothing ever connects. */
const notConnected = (c: { profile: string; token: string }) =>
  `Your Chrome didn’t connect. Check that the “${c.profile}” profile in Settings › Browser still exists and has Microsoft’s Playwright Extension installed and on${c.token ? ', and that the token is current (copy it again from Manage clients)' : ', and that someone approved the connection in Chrome'}.`;

const sessions = new Map<string, Session>();
/** Agents waiting for one of the MAX_BROWSERS places, by agent, so Stop can take them out. */
const queue: { agentId: string; go: () => void; drop: (e: Error) => void }[] = [];
/** Counts each agent's stops: a request that started before the latest one doesn't open a browser. */
const stops = new Map<string, number>();
const STOPPED = 'this agent was stopped.';
/** Websites each agent may type into this turn (the user said yes once). */
const grants = new Map<string, Set<string>>();

async function sessionFor(agent: Agent): Promise<Session> {
  const have = sessions.get(agent.id);
  if (have && !have.dead) return have;
  if (have) sessions.delete(agent.id);
  const stop = stops.get(agent.id) ?? 0;
  if (sessions.size >= MAX_BROWSERS) {
    const before = agent.activity;
    agent.activity = 'Waiting for the browser (other agents are using it)…';
    changed();
    try {
      await new Promise<void>((go, drop) => queue.push({ agentId: agent.id, go, drop }));
    } finally {
      if (agent.activity.startsWith('Waiting for the browser')) agent.activity = before;
      changed();
    }
  }
  const b = state.settings.browser;
  // The fresh browser gets no way out but Chief's proxy; if it can't start, neither does the browser.
  // (In your Chrome the user's own network settings apply, so the check after each call is the fence.)
  const proxy = b?.mode === 'chrome' ? undefined : await freshProxy(agent.id);
  // Stopped while waiting for the place or the proxy: hand the place on rather than take it.
  if ((stops.get(agent.id) ?? 0) !== stop) {
    queue.shift()?.go();
    throw new Error(STOPPED);
  }
  const s = new Session(agent.cwd, !!b?.headed, b?.mode === 'chrome' ? { profile: b.profile, token: b.connect === 'token' ? readToken() : '', name: agent.name } : undefined, proxy);
  sessions.set(agent.id, s);
  await s.ready;
  return s;
}

/** Each fresh browser's own filter: nothing on this Mac or the local network, except that agent's
 *  own pages (browserPreview.ts), so one agent's browser can't open another project's. */
const proxies = new Map<string, () => void>();
async function freshProxy(agentId: string): Promise<string> {
  proxies.get(agentId)?.();
  try {
    const p = await startProxy((ip, port) => isPrivate(ip) && !(ip === '127.0.0.1' && port === previewPort(agentId)));
    proxies.set(agentId, p.close);
    return p.url;
  } catch (e: any) {
    throw new Error(`Chief couldn’t start the filter that keeps the browser off this Mac and the local network (${e?.message ?? e}).`);
  }
}

/** The agent's turn ended or it was stopped: close its browser (and everything in it). */
export function stopBrowser(agentId: string) {
  grants.delete(agentId);
  stopPreview(agentId);
  proxies.get(agentId)?.();
  proxies.delete(agentId);
  stops.set(agentId, (stops.get(agentId) ?? 0) + 1);
  // Its requests still waiting for a place end here, before they can open a browser.
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].agentId === agentId) queue.splice(i, 1)[0].drop(new Error(STOPPED));
  const s = sessions.get(agentId);
  if (!s) return;
  sessions.delete(agentId);
  queue.shift()?.go();
  // In the user's own Chrome, the agent's tabs are closed rather than left behind.
  if (s.chrome && !s.dead) void s.closeTabs().finally(() => s.stop());
  else s.stop();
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
async function fenceTabs(s: Session, agentId: string): Promise<string | null> {
  const tabs = parseTabs(textOf(await s.call('browser_tabs', { action: 'list' })));
  const bad: { index: number; url: string; why: string }[] = [];
  for (const t of tabs) {
    if (t.url.startsWith('chrome-error://') || isOwnPage(agentId, t.url)) continue;
    const why = ownPagesOnly() && t.url !== 'about:blank' && t.url !== '' ? ONLY_OWN : await addressProblem(t.url, true);
    if (why) bad.push({ ...t, why });
  }
  for (const t of bad.sort((a, b) => b.index - a.index)) await s.call('browser_tabs', { action: 'close', index: t.index }).catch(() => {});
  return bad.length ? `Chief closed ${bad.map((t) => t.url).join(', ')}: ${bad[0].why}.` : null;
}

/** The current page's address, for asking "type into …?". */
async function currentUrl(s: Session): Promise<string> {
  const tabs = parseTabs(textOf(await s.call('browser_tabs', { action: 'list' })));
  return (tabs.find((t) => t.current) ?? tabs[0])?.url ?? '';
}
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname || 'this page';
  } catch {
    return 'this page';
  }
};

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
/** Tools that only look (in your-Chrome mode, everything else needs "act" for the site). */
const READING = new Set([
  'browser_navigate',
  'browser_navigate_back',
  'browser_snapshot',
  'browser_find',
  'browser_take_screenshot',
  'browser_wait_for',
  'browser_tabs',
  'browser_close',
  'browser_resize',
  'browser_console_messages',
]);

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

const siteOf = (url: string) => {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : '';
  } catch {
    return '';
  }
};

/** Your-Chrome mode: may the agent look at (or act on) this website? Asked once per site per job,
 *  never "always": the agent is signed in as the user there. Acting includes looking. */
async function okInChrome(agent: Agent, kind: 'look' | 'act', site: string, detail = ''): Promise<string | null> {
  const mine = grants.get(agent.id) ?? new Set<string>();
  if (mine.has(`act ${site}`) || (kind === 'look' && mine.has(`look ${site}`))) return null;
  const r =
    kind === 'look'
      ? await askUser(agent, { tool: 'browser:chrome-look', summary: `Open ${site} in your Chrome`, reason: 'You may be signed in there, so it sees what you’d see', input: { site } })
      : await askUser(agent, {
          tool: 'browser:chrome-act',
          summary: `Click and type on ${site} in your Chrome${detail ? ` (first: ${detail})` : ''}`,
          reason: 'It acts as you there: what it clicks or sends is really done',
          input: { site, ...(detail ? { first: detail } : {}) },
        });
  if (!r.allow) return r.message ?? 'The user didn’t approve this, so it wasn’t done.';
  mine.add(`${kind} ${site}`);
  grants.set(agent.id, mine);
  return null;
}

/** Your-Chrome mode, after every call: a page that went somewhere new (a link, a redirect) needs a
 *  yes to be seen; if it's declined, those tabs are closed and the result isn't handed over. */
async function fenceSites(agent: Agent, s: Session): Promise<string | null> {
  const tabs = parseTabs(textOf(await s.call('browser_tabs', { action: 'list' })));
  const declined: number[] = [];
  for (const t of tabs) {
    const site = isOwnPage(agent.id, t.url) ? '' : siteOf(t.url);
    if (site && (await okInChrome(agent, 'look', site))) declined.push(t.index);
  }
  for (const i of declined.sort((a, b) => b - a)) await s.call('browser_tabs', { action: 'close', index: i }).catch(() => {});
  return declined.length ? 'The page went to a website the user didn’t let you see, so Chief closed it. Don’t try to reach it another way.' : null;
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
  const inChrome = mode() === 'chrome';
  // The agent's own pages: "project:/…" becomes the address Chief serves its project folder at.
  if (typeof args.url === 'string') {
    try {
      args.url = (await projectAddress(agent.id, agent.cwd, args.url)) ?? args.url;
    } catch (e: any) {
      return fail(`Chief couldn’t serve the project’s pages: ${e?.message ?? e}`);
    }
  }
  if ((name === 'browser_navigate' || (name === 'browser_tabs' && args.action === 'new' && args.url)) && !isOwnPage(agent.id, String(args.url))) {
    if (ownPagesOnly()) return fail(`${ONLY_OWN}.`);
    const why = await addressProblem(String(args.url ?? ''));
    if (why) return fail(`${why}.`);
    if (inChrome) {
      const denied = await okInChrome(agent, 'look', siteOf(String(args.url)));
      if (denied) return fail(denied);
    }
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
    const acting = !READING.has(name);
    const here = v.need === 'free' && !(inChrome && acting) && !secret ? '' : await currentUrl(s);
    const site = hostOf(here);
    // On its own pages the agent clicks and types freely: nothing it types leaves for a website.
    const own = !!here && isOwnPage(agent.id, here);
    if (own && !secret && v.need !== 'each') {
      /* its own page */
    } else if (ownPagesOnly() && (secret || v.need !== 'free' || (inChrome && acting))) {
      return fail(`${ONLY_OWN}.`);
    } else if (inChrome && acting && !secret && v.need !== 'each') {
      const denied = await okInChrome(agent, 'act', site, String(args.element ?? '').slice(0, 80));
      if (denied) return fail(denied);
    } else if (secret) {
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
    const fenced = await fenceTabs(s, agent.id).catch(() => null);
    if (fenced) return fail(fenced);
    if (inChrome) {
      const unseen = await fenceSites(agent, s);
      if (unseen) return fail(unseen);
    }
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
export const browserStatus = () => ({ chrome: fs.existsSync(chromePath), problem: browserProblem(), running: sessions.size, tokenSet: !!readToken() });

/** Settings › Browser › Test: connect to the user's Chrome, open a blank tab in a "Chief" group,
 *  read it and close it. */
export async function testChrome(): Promise<string> {
  const b = state.settings.browser;
  if (!b?.profile) throw new Error('Enter the Chrome profile first.');
  if (b.connect === 'token' && !readToken()) throw new Error('Paste the extension’s token first.');
  const dir = path.join(HOME, 'browser-test');
  fs.mkdirSync(dir, { recursive: true });
  const s = new Session(dir, false, { profile: b.profile, token: b.connect === 'token' ? readToken() : '', name: 'test' });
  try {
    await s.ready;
    // With "ask each time", the user approves in Chrome, so this waits longer.
    const r = await s.rpc('tools/call', { name: 'browser_tabs', arguments: { action: 'list' } }, b.connect === 'ask' ? 90_000 : 15_000);
    if (r?.isError) throw new Error(textOf(r));
    await s.closeTabs();
    return 'Connected to your Chrome.';
  } catch (e: any) {
    const why = String(e?.message ?? e);
    throw new Error(why.startsWith('Your Chrome didn’t connect') ? why : `Chrome didn’t connect: ${why.slice(0, 300)}`);
  } finally {
    s.stop();
  }
}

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
  const wrap = (fn: (body: any) => unknown) => async (req: express.Request, res: express.Response) => {
    try {
      res.json((await fn(req.body ?? {})) ?? { ok: true });
    } catch (e: any) {
      res.status(400).json({ error: e?.message ?? String(e) });
    }
  };
  app.post(
    '/api/browser/token',
    wrap((b) => void saveToken(b.token)),
  );
  app.delete(
    '/api/browser/token',
    wrap(() => void clearToken()),
  );
  app.post(
    '/api/browser/test',
    wrap(async () => ({ message: await testChrome() })),
  );
}
