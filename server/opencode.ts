// Agents on OpenCode's free models. OpenCode lets only its own program use them, so Chief installs a
// pinned copy of that program (shared/opencode.ts has the version) and drives it the way Claude Code
// and Codex are driven: `opencode acp`, which speaks the Agent Client Protocol (JSON-RPC, one message
// per line) on stdin and stdout. No account or key: OpenCode gives its free tier a key of its own.
//
// Safety is Chief's, not OpenCode's. OpenCode allows everything by default; here every step asks
// (opencodeConfig), the project folder's own OpenCode settings and plugins are switched off, and each
// request is answered by Chief's rules and approval inbox (TurnOpts.permit → approvals.ts). The
// program runs with an agent's environment (no keys), in its own process group, and keeps its
// database and caches in Chief's folder, not the user's home.
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import express from 'express';
import type { ProviderHealth } from '../shared/types.ts';
import { OPENCODE_VERSION, acpState, flushText, modelsFrom, opencodeConfig, readUpdate, chiefTool, type AcpEvent } from '../shared/opencode.ts';
import type { Norm, TurnHandle, TurnOpts } from './providers.ts';
import { check } from './policy.ts';
import { groupsOf, signalGroups } from './procTree.ts';
import { HOME, state } from './store.ts';
import { enabledModels } from '../shared/models.ts';
import { workerEnv } from './workerEnv.ts';

const ROOT = path.join(HOME, 'opencode');
const PKG_DIR = path.join(ROOT, OPENCODE_VERSION);
/** OpenCode's own database, caches and logs (its XDG folders). */
const DATA = path.join(ROOT, 'data');
const platformPkg = () => `@opencode/cli-${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`;

/** The installed program, or '' when it isn't set up. CHIEF_OPENCODE_BIN points at another copy
 *  (tests use a stand-in). */
export function opencodeBin(): string {
  if (process.env.CHIEF_OPENCODE_BIN) return process.env.CHIEF_OPENCODE_BIN;
  const bin = path.join(PKG_DIR, 'node_modules', ...platformPkg().split('/'), 'bin', 'opencode');
  return fs.existsSync(bin) ? bin : '';
}

/** The environment OpenCode runs in: an agent's (none of Chief's or the providers' keys), its data
 *  in Chief's folder, Chief's settings, and none of the project folder's own settings or plugins. */
export function opencodeEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const x = (d: string) => path.join(DATA, d);
  return {
    ...workerEnv([], from),
    XDG_CONFIG_HOME: x('config'),
    XDG_DATA_HOME: x('data'),
    XDG_STATE_HOME: x('state'),
    XDG_CACHE_HOME: x('cache'),
    OPENCODE_CONFIG_CONTENT: JSON.stringify(opencodeConfig()),
    OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    // Not Claude Code's instructions and skills from the user's own ~/.claude: Chief gives its own.
    OPENCODE_DISABLE_CLAUDE_CODE: '1',
  };
}

// ---- Installing: npm, from the Node Chief runs on, into Chief's folder. Only the program for this
// Mac is fetched (npm skips the other platforms' packages), and no install scripts run.
let installing: Promise<string> | null = null;
export function installOpenCode(): Promise<string> {
  installing ??= new Promise<string>((resolve, reject) => {
    fs.mkdirSync(PKG_DIR, { recursive: true });
    fs.writeFileSync(path.join(PKG_DIR, 'package.json'), JSON.stringify({ name: 'chief-opencode', private: true }));
    const nodeDir = path.dirname(process.execPath);
    const env = { ...workerEnv([]), PATH: `${nodeDir}:${process.env.PATH ?? '/usr/bin:/bin'}` };
    execFile(
      'npm',
      ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--save-exact', `@opencode/cli@${OPENCODE_VERSION}`],
      { cwd: PKG_DIR, env, timeout: 600_000, maxBuffer: 4 << 20 },
      (err, _out, errOut) => {
        const bin = opencodeBin();
        if (err || !bin)
          return reject(
            new Error(
              `Couldn’t download OpenCode: ${String(errOut || err?.message || 'not found after installing')
                .trim()
                .slice(-400)}`,
            ),
          );
        resolve(bin);
      },
    );
  }).finally(() => (installing = null));
  return installing;
}

// ---- One connection to `opencode acp`.
interface Conn {
  child: ChildProcess;
  call: (method: string, params: unknown) => Promise<any>;
  notify: (method: string, params: unknown) => void;
  stderr: () => string;
}

function connect(bin: string, cwd: string, onRequest: (method: string, params: any) => Promise<unknown>, onUpdate: (u: any) => void): Conn {
  const child = spawn(bin, ['acp'], { cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'], env: opencodeEnv() });
  live.add(child);
  child.on('exit', () => live.delete(child));
  let next = 0;
  const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  const write = (m: object) => {
    if (child.stdin?.writable) child.stdin.write(JSON.stringify(m) + '\n');
  };
  let stderr = '';
  child.stderr?.on('data', (c) => (stderr = (stderr + c).slice(-4000)));
  const gone = (why: string) => {
    for (const w of waiting.values()) w.reject(new Error(why));
    waiting.clear();
  };
  child.on('error', (e: NodeJS.ErrnoException) => gone(e.code === 'ENOENT' ? 'OpenCode isn’t installed. Set it up in Settings › AI accounts.' : e.message));
  child.on('exit', (code) => gone(`OpenCode stopped (exit code ${code})${stderr.trim() ? `: ${stderr.trim().slice(-300)}` : ''}`));
  readline.createInterface({ input: child.stdout! }).on('line', (line) => {
    if (!line.trim().startsWith('{')) return;
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (process.env.CHIEF_DEBUG === '1') console.error(`[chief] opencode ← ${line.slice(0, 1500)}`);
    if (m.method === undefined && m.id !== undefined) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.reject(new Error(String(m.error.message ?? 'OpenCode refused the request') + (m.error.data ? `: ${JSON.stringify(m.error.data).slice(0, 300)}` : '')));
      else w?.resolve(m.result);
    } else if (m.method === 'session/update') {
      onUpdate(m.params?.update);
    } else if (m.id !== undefined) {
      onRequest(m.method, m.params).then(
        (result) => write({ jsonrpc: '2.0', id: m.id, result }),
        (e) => write({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: String(e?.message ?? e) } }),
      );
    }
  });
  return {
    child,
    call: (method, params) =>
      new Promise((resolve, reject) => {
        const id = ++next;
        waiting.set(id, { resolve, reject });
        write({ jsonrpc: '2.0', id, method, params });
      }),
    notify: (method, params) => write({ jsonrpc: '2.0', method, params }),
    stderr: () => stderr,
  };
}

const INIT = { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'chief', version: '1' } };

const live = new Set<ChildProcess>();
function stopTree(child: ChildProcess, sig: NodeJS.Signals = 'SIGTERM') {
  if (!child.pid) return;
  try {
    signalGroups(groupsOf(child.pid), sig);
  } catch {
    /* gone */
  }
  try {
    process.kill(-child.pid, sig);
  } catch {
    /* gone */
  }
}
/** Chief is stopping: so is every OpenCode it started. */
export function stopAllOpenCode(sig: NodeJS.Signals = 'SIGTERM') {
  for (const c of live) stopTree(c, sig);
}

/** With approvals off there's no one to ask: a step Chief's rules would ask about is refused
 *  (Careful mode's limits included), the way Claude Code's deny rules refuse key files. */
export const allowedUnasked = (tool: string, input: unknown, cwd: string, careful: boolean) => !check(tool, input, cwd, careful).ask;

/** The instructions go in the first message of a session: ACP has no separate place for them. */
export const firstMessage = (system: string, prompt: string) => `<instructions>\n${system.trim()}\n</instructions>\n\n${prompt}`;

/** One turn of an OpenCode agent. Same contract as runTurn (server/providers.ts). */
export function runOpenCodeTurn(o: TurnOpts): TurnHandle {
  const emit = (n: Norm) => o.onEvent(n);
  const st = acpState();
  let cost = 0;
  /** The first step refused this turn, and why. */
  let denied = null as { step: string; why: string } | null;
  let stopped = false;
  /** Answers given this turn. OpenCode can ask twice about one step (a write outside the folder:
   *  once for leaving the folder, once for writing), and the user is asked only once. */
  const answered = new Map<string, Promise<{ allow: boolean; message?: string }>>();
  /** Asks OpenCode to stop the turn, once a session is running. */
  let stopHandle = () => {};
  const bin = opencodeBin();
  // No model given: the one chosen in Settings. Never OpenCode's own default, which may keep what
  // it's sent: only a model switched on.
  o = { ...o, model: o.model || opencodeModel() };
  const no = !bin ? 'OpenCode isn’t set up yet. Set it up in Settings › AI accounts.' : !o.model ? 'No OpenCode model is switched on. Switch one on in Settings › Models.' : '';
  if (no) {
    const text = no;
    setImmediate(() => emit({ kind: 'result', text, isError: true }));
    return { stop: () => {}, done: Promise.resolve({ code: 1, stderr: text }) };
  }

  const toEvent = (e: AcpEvent) => {
    if (e.kind === 'cost') cost = e.usd;
    else emit(e as Norm);
  };
  const conn = connect(
    bin,
    o.cwd,
    async (method, params) => {
      if (method !== 'session/request_permission') throw new Error(`${method} isn’t offered`);
      const options: { optionId: string; kind: string }[] = Array.isArray(params?.options) ? params.options : [];
      const pick = (kind: string) => ({ outcome: { outcome: 'selected', optionId: options.find((x) => x.kind === kind)?.optionId ?? (kind === 'allow_once' ? 'once' : 'reject') } });
      const { tool, input } = chiefTool(params?.toolCall ?? {});
      const id = String(params?.toolCall?.toolCallId ?? '');
      // Unrestricted: no checks, as for every other provider. Approvals off: no one is asked, so what
      // the rules would ask about is refused. Otherwise Chief's rules and approval inbox decide.
      const decide = async () => (o.autonomy === 'full' ? { allow: true } : o.permit ? o.permit(tool, input, id) : { allow: allowedUnasked(tool, input, o.cwd, o.autonomy === 'edits') });
      const key = `${id}\n${tool}\n${JSON.stringify(input)}`;
      if (!id || !answered.has(key)) answered.set(key, decide());
      const answer = await answered.get(key)!;
      if (!answer.allow && !denied) denied = { step: describe(tool, input), why: (answer.message ?? '').trim().slice(0, 300) };
      return pick(answer.allow ? 'allow_once' : 'reject_once');
    },
    (u) => readUpdate(u, toEvent, st),
  );

  const done = new Promise<{ code: number | null; stderr: string }>((resolve) => {
    let settled = false;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      stopTree(conn.child);
      resolve({ code, stderr: conn.stderr().trim() });
    };
    conn.child.on('close', (code) => finish(code));
    conn.child.on('exit', (code) => setTimeout(() => finish(code), 1500).unref());
    conn.child.on('error', () => finish(-1));
  });

  (async () => {
    await conn.call('initialize', INIT);
    let sessionId = o.resume && o.sessionId ? o.sessionId : '';
    let fresh = !sessionId;
    if (sessionId) {
      // Carry on in the same session (it remembers the earlier turns), without replaying them.
      await conn.call('session/resume', { sessionId, cwd: o.cwd, mcpServers: [] }).catch(() => (fresh = true));
    }
    if (fresh) sessionId = (await conn.call('session/new', { cwd: o.cwd, mcpServers: [] }))?.sessionId ?? '';
    if (!sessionId) throw new Error('OpenCode didn’t start a session.');
    emit({ kind: 'session', sessionId });
    if (o.model) await conn.call('session/set_config_option', { sessionId, configId: 'model', value: o.model });
    if (o.model) emit({ kind: 'model', model: o.model });
    stopHandle = () => conn.notify('session/cancel', { sessionId });
    const r = await conn.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: fresh ? firstMessage(o.systemPrompt, o.prompt) : o.prompt }] });
    flushText(st, toEvent);
    const u = r?.usage ?? {};
    const usage = { input: Number(u.inputTokens) || 0, output: Number(u.outputTokens) || 0, cacheRead: Number(u.cachedReadTokens) || 0 };
    const why = String(r?.stopReason ?? '');
    // OpenCode ends the turn when a step is refused: say which one, so Chief can decide what next.
    const text =
      why === 'cancelled' && denied
        ? `${st.last ? `${st.last}\n\n` : ''}Stopped: the step “${denied.step}” wasn’t allowed${denied.why ? ` (${denied.why})` : ''}. OpenCode ends its turn when a step is refused.`
        : why === 'max_tokens'
          ? `${st.last}\n\n(It ran out of room for its answer.)`.trim()
          : st.last;
    emit({ kind: 'result', text, isError: (why === 'cancelled' && !denied) || why === 'refusal', costUsd: cost, tokensIn: usage.input + usage.cacheRead, tokensOut: usage.output, usage });
  })()
    .catch((e) => {
      flushText(st, toEvent);
      if (!stopped) emit({ kind: 'result', text: String(e?.message ?? e), isError: true });
    })
    .finally(() => {
      conn.child.stdin?.end();
      setTimeout(() => stopTree(conn.child), 500).unref();
    });

  return {
    stop: () => {
      stopped = true;
      stopHandle();
      setTimeout(() => stopTree(conn.child), 1500).unref();
    },
    done,
  };
}

/** A step in a few words, for the note when one was refused. */
function describe(tool: string, input: any): string {
  const i = input ?? {};
  return tool === 'Bash' ? `run ${String(i.command ?? '').slice(0, 120)}` : i.file_path ? `${tool.toLowerCase()} ${i.file_path}` : tool;
}

/** The model an OpenCode agent uses: the one chosen in Settings, else the first switched on. */
export function opencodeModel(): string {
  const on = enabledModels('opencode', state.settings.models, state.health).map((m) => m.id);
  return on.includes(state.settings.opencodeModel) ? state.settings.opencodeModel : (on[0] ?? '');
}

// ---- Health: installed, which version, and the free models it offers today (asked from a new
// session, which lists them; kept for half an hour).
let models: { at: number; list: ReturnType<typeof modelsFrom> } = { at: 0, list: [] };
const MODELS_FOR = 30 * 60_000;

function version(bin: string): Promise<string> {
  return new Promise((resolve) =>
    execFile(bin, ['--version'], { env: opencodeEnv(), timeout: 20_000 }, (e, out) =>
      resolve(
        e
          ? ''
          : String(out)
              .trim()
              .replace(/^opencode\s+v?/i, ''),
      ),
    ),
  );
}

async function listModels(bin: string): Promise<ReturnType<typeof modelsFrom>> {
  const dir = path.join(ROOT, 'probe');
  fs.mkdirSync(dir, { recursive: true });
  const conn = connect(
    bin,
    dir,
    async () => ({ outcome: { outcome: 'cancelled' } }),
    () => {},
  );
  try {
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('OpenCode didn’t answer')), 30_000).unref());
    await Promise.race([conn.call('initialize', INIT), timeout]);
    const s = await Promise.race([conn.call('session/new', { cwd: dir, mcpServers: [] }), timeout]);
    void conn.call('session/close', { sessionId: s?.sessionId }).catch(() => {});
    return modelsFrom(s?.configOptions);
  } finally {
    setTimeout(() => stopTree(conn.child), 300).unref();
  }
}

export async function openCodeHealth(refresh = false): Promise<ProviderHealth> {
  const bin = opencodeBin();
  if (!bin) return { installed: false, loggedIn: false, version: '', detail: 'Not set up', catalog: [] };
  const v = await version(bin);
  if (!v) return { installed: true, loggedIn: false, version: '', detail: 'OpenCode is installed but doesn’t start. Set it up again.', catalog: [] };
  if (refresh || !models.list.length || Date.now() - models.at > MODELS_FOR) {
    try {
      models = { at: Date.now(), list: await listModels(bin) };
    } catch (e: any) {
      if (!models.list.length) return { installed: true, loggedIn: false, version: v, detail: `Couldn’t list OpenCode’s free models: ${e?.message ?? e}`, catalog: [] };
    }
  }
  const n = models.list.length;
  return {
    installed: true,
    loggedIn: n > 0,
    version: `OpenCode ${v}`,
    detail: n ? `${n} free models, no account needed` : 'OpenCode offers no free models right now',
    catalog: models.list,
  };
}

/** Settings › AI accounts: set OpenCode up (download the pinned copy), then look again. */
export function opencodeRouter(afterSetup: () => Promise<void>) {
  const r = express.Router({ caseSensitive: true });
  r.post('/opencode/setup', async (_req, res) => {
    try {
      await installOpenCode();
      models = { at: 0, list: [] };
      await afterSetup();
      res.json({ ok: true });
    } catch (e: any) {
      res.status(400).json({ error: e?.message ?? String(e) });
    }
  });
  return r;
}
