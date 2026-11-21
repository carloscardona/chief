// Which of the user's connectors (Gmail, Calendar, … from their Claude account, and Codex's own
// tools) an agent can use. The rule: nothing, unless Chief grants it for the task, and then only
// the reading tools listed here. Everything else is switched off for the run, not just discouraged.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Access, Connector } from '../shared/types.ts';

interface AccessDef {
  /** Tool-name prefix Claude Code gives this connector: mcp__<server>__<tool>. */
  server: string;
  label: string;
  /** Tools that run without asking. */
  tools: string[];
  /** Tools that are available but each call waits for the user's yes (approval inbox). */
  ask?: string[];
  /** Which read access has to be ready for this one to be offered. */
  needs?: Connector;
}

const AIRTABLE_READ = [
  'ping',
  'list_workspaces',
  'list_bases',
  'search_bases',
  'list_tables_for_base',
  'get_table_schema',
  'list_views_for_table',
  'list_records_for_table',
  'search_records',
  'analyze_table',
  'list_record_comments',
  'search_candidate_linked_records',
];

export const ACCESS: Record<Access, AccessDef> = {
  email: {
    server: 'claude_ai_Gmail',
    label: 'Gmail',
    // Reading, plus drafts: a draft sits in Gmail until the user sends it themselves.
    tools: ['search_threads', 'get_thread', 'get_message', 'list_labels', 'list_drafts', 'get_draft', 'create_draft', 'update_draft'],
  },
  calendar: {
    server: 'claude_ai_Google_Calendar',
    label: 'Google Calendar',
    tools: ['list_calendars', 'list_events', 'get_event', 'search_events', 'suggest_time'],
  },
  send_email: {
    server: 'claude_ai_Gmail',
    label: 'Gmail (send, with your OK)',
    tools: ['search_threads', 'get_thread', 'get_message', 'list_labels', 'list_drafts', 'get_draft', 'create_draft', 'update_draft'],
    ask: ['send_message', 'reply', 'forward'],
    needs: 'email',
  },
  edit_calendar: {
    server: 'claude_ai_Google_Calendar',
    label: 'Google Calendar (change, with your OK)',
    tools: ['list_calendars', 'list_events', 'get_event', 'search_events', 'suggest_time'],
    ask: ['create_event', 'update_event', 'delete_event', 'respond_to_event'],
    needs: 'calendar',
  },
  airtable: {
    server: 'claude_ai_Airtable',
    label: 'Airtable',
    // Reading bases, tables and records. Not list_secrets, and nothing about interfaces, pages,
    // automations or forms.
    tools: AIRTABLE_READ,
  },
  edit_airtable: {
    server: 'claude_ai_Airtable',
    label: 'Airtable (change records, with your OK)',
    tools: AIRTABLE_READ,
    // Records and comments only. Creating or deleting tables, fields, bases, automations or
    // interfaces, and publishing forms, are never available.
    ask: ['create_records_for_table', 'update_records_for_table', 'delete_records_for_table', 'create_record_comment'],
    needs: 'airtable',
  },
};

/** Connector tools that wait for the user's yes. */
export const ASK_TOOLS = new Set(Object.values(ACCESS).flatMap((d) => (d.ask ?? []).map((t) => `mcp__${d.server}__${t}`)));

const norm = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, '_');

/** What Claude Code loads on this Mac: server names and their tools. Learned by starting it once. */
let claude: { servers: string[]; tools: string[]; at: number } | null = null;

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
      for (let i; (i = buf.indexOf('\n')) >= 0; ) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.includes('"init"')) continue;
        try {
          const j = JSON.parse(line);
          if (j.subtype !== 'init') continue;
          claude = {
            servers: (j.mcp_servers ?? []).map((s: any) => norm(String(s.name))),
            tools: (j.tools ?? []).filter((t: string) => t.startsWith('mcp__')),
            at: Date.now(),
          };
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

/** Which grants can actually work: the connector is on in Settings and was found connected. */
export function available(enabled: Partial<Record<Connector, boolean>>): Access[] {
  return (['email', 'calendar', 'airtable'] as const).filter((a) => enabled[a] && !!claude?.tools.some((t) => t.startsWith(`mcp__${ACCESS[a].server}__`)));
}

/** Whether a grant can be given now: its read access is ready, and sending needs approvals on. */
export function grantable(a: Access, ready: Access[], approvalsOn: boolean) {
  const d = ACCESS[a];
  if (d.needs) return ready.includes(d.needs) && approvalsOn;
  return ready.includes(a);
}

/** Claude Code flags for a run that may use `grants`, on top of Chief's own servers in `own`.
 *  No grants: strict mode, so the user's connectors, plugins and MCP servers don't load at all.
 *  Grants: everything loads, and every server and tool that isn't granted is disallowed. */
export function claudeConnectorArgs(own: Record<string, unknown>, grants: Access[]): { args: string[]; allowed: string[]; granted: Access[] } {
  const config = JSON.stringify({ mcpServers: own });
  const ok = grants.filter((g) => claude?.tools.some((t) => t.startsWith(`mcp__${ACCESS[g].server}__`)));
  // Fail closed: if we don't know what would load, nothing does.
  if (!ok.length || !claude) return { args: ['--strict-mcp-config', '--mcp-config', config], allowed: [], granted: [] };

  const keepServers = new Set([...Object.keys(own), ...ok.map((g) => ACCESS[g].server)]);
  const allowed = [...new Set(ok.flatMap((g) => ACCESS[g].tools.map((t) => `mcp__${ACCESS[g].server}__${t}`)))];
  // Send/change tools stay available but aren't pre-approved, so each call becomes a permission
  // request that goes to the approval inbox.
  const askable = new Set(ok.flatMap((g) => (ACCESS[g].ask ?? []).map((t) => `mcp__${ACCESS[g].server}__${t}`)));
  const deny = new Set<string>();
  for (const s of claude.servers) if (!keepServers.has(s)) deny.add(`mcp__${s}`);
  for (const t of claude.tools) {
    const server = t.split('__')[1];
    if (!keepServers.has(server)) deny.add(`mcp__${server}`);
    else if (!Object.keys(own).includes(server) && !allowed.includes(t) && !askable.has(t)) deny.add(t);
  }
  return { args: ['--mcp-config', config, '--disallowedTools', [...deny].join(',')], allowed, granted: ok };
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
        if (!e)
          codexServers = (JSON.parse(String(out)) as any[])
            .filter((s) => s.enabled !== false && defined.has(String(s.name)))
            .map((s) => String(s.name));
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
