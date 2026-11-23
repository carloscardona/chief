// Claude Code's side of connectors: which claude.ai connectors it would load (probeClaude feeds the
// catalog in connectorHub.ts), and the flags that switch off everything an agent wasn't granted.
// The rule: nothing, unless Chief grants it for the task. Connectors Chief can call itself reach
// agents through Chief's proxy instead; only claude.ai-only ones load inside Claude Code.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Access } from '../shared/types.ts';
import { claudeRoutePlan, setClaudeInventory } from './connectorHub.ts';
import { changed, state } from './store.ts';

const norm = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, '_');

/** What Claude Code loads on this Mac: server names and their tools. Learned by starting it once. */
let claude: { servers: string[]; tools: string[]; at: number } | null = null;

/** Looks in a row that found no claude.ai connectors. */
let emptyLooks = 0;
const claudeAi = (inv: { servers: string[] } | null) => (inv?.servers ?? []).filter((x) => x.startsWith('claude_ai_')).length;
/** How many looks in a row must find none before Chief believes it (and stops looking again). */
export const EMPTY_LOOKS = 3;
const RETRY_MS = 45_000;

/** Whether to keep the last list instead of this look's. Claude Code fetches your claude.ai
 *  connectors over the internet as it starts; on a slow or freshly signed-in Mac it can report in
 *  before they arrive and list none. So a look that finds none doesn't clear the list until
 *  EMPTY_LOOKS looks in a row (about 45 seconds apart) agree. `emptyBefore` is how many came before. */
export function keepLast(prev: { servers: string[] } | null, next: { servers: string[] }, emptyBefore: number): boolean {
  return claudeAi(prev) > 0 && claudeAi(next) === 0 && emptyBefore + 1 < EMPTY_LOOKS;
}

/** What the last look found, for Settings › Connectors (so an empty list can say why). */
function noteLook(found: number, retrying: boolean) {
  state.connectorLook = { at: Date.now(), claudeAi: found, retrying };
  changed();
}

/** Start `claude -p`, read its init event, and stop it before it ever calls a model. */
export function probeClaude(env: NodeJS.ProcessEnv, cwd: string): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn('claude', ['-p', '--output-format', 'stream-json', '--verbose', '--model', 'haiku', '--permission-prompts', 'none', '--no-session-persistence'], {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let buf = '';
    const done = () => {
      clearTimeout(timer);
      child.kill('SIGKILL');
      resolve();
    };
    const timer = setTimeout(done, 90_000);
    child.stdout.on('data', (c: Buffer) => {
      buf += c.toString();
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.includes('"init"')) continue;
        try {
          const j = JSON.parse(line);
          if (j.subtype !== 'init') continue;
          const next = {
            servers: (j.mcp_servers ?? []).map((s: any) => norm(String(s.name))),
            tools: (j.tools ?? []).filter((t: string) => t.startsWith('mcp__')),
            at: Date.now(),
          };
          const found = claudeAi(next);
          if (!found) {
            if (!keepLast(claude, next, emptyLooks)) ((claude = next), setClaudeInventory({ servers: next.servers, tools: next.tools }));
            emptyLooks++;
            // None yet: look again shortly, a few times, in case they were still loading.
            const retrying = emptyLooks < EMPTY_LOOKS;
            if (retrying) setTimeout(() => void probeClaude(env, cwd), RETRY_MS).unref();
            noteLook(0, retrying);
          } else {
            emptyLooks = 0;
            claude = next;
            setClaudeInventory({ servers: next.servers, tools: next.tools });
            noteLook(found, false);
          }
        } catch {
          continue;
        }
        return done();
      }
    });
    child.on('error', done);
    child.on('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    // Its stdin carries the prompt; it is killed as soon as the init event arrives.
    child.stdin.end('hi');
  });
}

/** Claude Code flags for a run, on top of Chief's own servers in `own`.
 *  No claude.ai grants: strict mode, so the user's connectors, plugins and MCP servers don't load.
 *  Grants on claude.ai-only connectors: everything loads, and every server and tool that isn't
 *  granted is disallowed; tools that change things stay available but un-approved, so each call
 *  goes to the approval inbox. */
export function claudeConnectorArgs(own: Record<string, unknown>, access: Access[] | undefined): { args: string[]; allowed: string[]; granted: string[] } {
  const config = JSON.stringify({ mcpServers: own });
  const plan = claudeRoutePlan(access).filter((p) => claude?.servers.includes(p.server));
  // Fail closed: if we don't know what would load, nothing does.
  if (!plan.length || !claude) return { args: ['--strict-mcp-config', '--mcp-config', config], allowed: [], granted: [] };

  const keepServers = new Set([...Object.keys(own), ...plan.map((p) => p.server)]);
  const allowed = [...new Set(plan.flatMap((p) => p.allowed))];
  const askable = new Set(plan.flatMap((p) => p.askable));
  const deny = new Set<string>();
  for (const s of claude.servers) if (!keepServers.has(s)) deny.add(`mcp__${s}`);
  for (const t of claude.tools) {
    const server = t.split('__')[1];
    if (!keepServers.has(server)) deny.add(`mcp__${server}`);
    else if (!Object.keys(own).includes(server) && !allowed.includes(t) && !askable.has(t)) deny.add(t);
  }
  return { args: ['--mcp-config', config, '--disallowedTools', [...deny].join(',')], allowed, granted: plan.map((p) => p.server) };
}

/** Codex's own MCP servers that are switched on; each is turned off for Chief's Codex runs. */
let codexServers: string[] = [];
export function probeCodex(): Promise<void> {
  // Only servers defined in config.toml can be switched off with -c (an override for anything else
  // makes Codex reject its config). Servers that come from Codex plugins go with --disable plugins.
  let defined = new Set<string>();
  try {
    const toml = fs.readFileSync(path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml'), 'utf8');
    defined = new Set([...toml.matchAll(/^\s*\[mcp_servers\.("?)([\w-]+)\1\]\s*$/gm)].map((m) => m[2]));
  } catch {
    /* no config */
  }
  return new Promise((resolve) =>
    execFile('codex', ['mcp', 'list', '--json'], { timeout: 20_000 }, (e, out) => {
      try {
        if (!e) codexServers = (JSON.parse(String(out)) as any[]).filter((s) => s.enabled !== false && defined.has(String(s.name))).map((s) => String(s.name));
      } catch {
        /* keep the last list */
      }
      resolve();
    }),
  );
}

/** Codex features that reach beyond the workspace: ChatGPT apps, plugins, the browser and the screen. */
const CODEX_OFF = ['apps', 'plugins', 'browser_use', 'browser_use_external', 'browser_use_full_cdp_access', 'computer_use', 'in_app_browser', 'remote_plugin'];

export function codexLockdownArgs(): string[] {
  const args: string[] = [];
  for (const s of codexServers) if (/^[\w-]+$/.test(s)) args.push('-c', `mcp_servers.${s}.enabled=false`);
  for (const f of CODEX_OFF) args.push('--disable', f);
  return args;
}

export const connectorStatus = () => ({ known: !!claude, servers: claude?.servers.length ?? 0, tools: claude?.tools.length ?? 0 });
