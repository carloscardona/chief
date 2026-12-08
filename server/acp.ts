// Agents run over the Agent Client Protocol (agentclientprotocol.com): the agent's own program,
// started as `<program> acp` or similar, speaking JSON-RPC (one message per line) on stdin and stdout.
// This file drives any such agent; each one is an AcpAgent entry (OpenCode: server/opencode.ts) with
// how to find, install and start its program, and its tools and models in Chief's terms.
//
// Safety is Chief's, not the agent's. Every agent's environment must make it ask before each step
// (OpenCode: opencodeConfig), and each request is answered by Chief's rules and approval inbox
// (TurnOpts.permit → approvals.ts). An agent that can't be made to ask isn't added. The program runs
// with an agent's environment (no keys) and in its own process group.
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import readline from 'node:readline';
import express from 'express';
import type { ProviderHealth } from '../shared/types.ts';
import { acpState, flushText, isAcpId, readUpdate, type AcpEvent, type AcpId, type AcpState } from '../shared/acp.ts';
import type { Norm, TurnHandle, TurnOpts } from './providers.ts';
import { check } from './policy.ts';
import { groupsOf, signalGroups } from './procTree.ts';
import { OPENCODE } from './opencode.ts';
import { CLINE } from './cline.ts';
import { state } from './store.ts';
import { ACP_MODEL_SETTING, enabledModels } from '../shared/models.ts';

export interface AcpAgent {
  id: AcpId;
  name: string;
  /** The installed program, or '' when it isn't set up. */
  bin: () => string;
  /** The arguments that start its ACP side. */
  args: string[];
  /** The environment it runs in. It must make the agent ask Chief before every step. */
  env: () => NodeJS.ProcessEnv;
  /** Sets it up (downloads Chief's pinned copy) and gives the program. */
  install: () => Promise<string>;
  /** Its tool calls in Claude Code's terms, which Chief's rules and screens understand. */
  toChief: AcpState['toChief'];
  /** The models it offers, from a new session's `configOptions`. */
  models: (configOptions: unknown) => { id: string; label: string; note: string }[];
  /** A model it may run. None: any it lists (the list is already only free models). */
  modelAllowed?: (id: string) => boolean;
  /** A session option that, when on, skips asking (Cline: auto_approve). Chief turns it off in
   *  every session and refuses the turn unless the agent reports it off. */
  approvalOption?: string;
  /** Why it can't start a turn in this folder (Cline: hooks or plugins it would run), or null. */
  folderProblem?: (cwd: string) => string | null;
  /** Signing in over ACP (`authenticate`): the method, and the code and page it prints meanwhile. */
  signIn?: { method: string; link: (stderr: string) => { code: string; url: string } | null };
  /** What it can and can't do beyond the folder, told to its agents. */
  abilities: string;
  /** What its models are called in a sentence ("free models"). */
  modelsWord: string;
  /** Health's line when it's ready with n models. */
  ready: (n: number) => string;
  /** A folder where a session can start just to list the models. */
  probeDir: () => string;
}

export const ACP: Record<AcpId, AcpAgent> = { opencode: OPENCODE, cline: CLINE };

/** The model an agent uses when none is given: the one chosen in Settings, else the first switched on. */
export function acpModel(id: AcpId): string {
  const s = state.settings;
  const on = enabledModels(id, s.models, state.health).map((m) => m.id);
  const chosen = s[ACP_MODEL_SETTING[id]];
  return on.includes(chosen) ? chosen : (on[0] ?? '');
}

// ---- One connection to the agent's program.
interface Conn {
  child: ChildProcess;
  call: (method: string, params: unknown) => Promise<any>;
  notify: (method: string, params: unknown) => void;
  stderr: () => string;
}

function connect(a: AcpAgent, bin: string, cwd: string, onRequest: (method: string, params: any) => Promise<unknown>, onUpdate: (u: any) => void): Conn {
  const child = spawn(bin, a.args, { cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'], env: a.env() });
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
  child.on('error', (e: NodeJS.ErrnoException) => gone(e.code === 'ENOENT' ? `${a.name} isn’t installed. Set it up in Settings › AI accounts.` : e.message));
  child.on('exit', (code) => gone(`${a.name} stopped (exit code ${code})${stderr.trim() ? `: ${stderr.trim().slice(-300)}` : ''}`));
  readline.createInterface({ input: child.stdout! }).on('line', (line) => {
    if (!line.trim().startsWith('{')) return;
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (process.env.CHIEF_DEBUG === '1') console.error(`[chief] ${a.id} ← ${line.slice(0, 1500)}`);
    if (m.method === undefined && m.id !== undefined) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.reject(new Error(String(m.error.message ?? `${a.name} refused the request`) + (m.error.data ? `: ${JSON.stringify(m.error.data).slice(0, 300)}` : '')));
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
/** How long an agent gets to stop before it's made to. */
const STOP_GRACE = 3_000;
/** Stops an agent's program and everything it started. Cline ignores SIGTERM but exits when its
 *  input closes, so the input is closed first; whatever is still running after STOP_GRACE is killed. */
function stopTree(child: ChildProcess, sig: NodeJS.Signals = 'SIGTERM') {
  if (!child.pid) return;
  child.stdin?.end();
  if (sig !== 'SIGKILL')
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) stopTree(child, 'SIGKILL');
    }, STOP_GRACE).unref();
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
/** Chief is stopping: so is every agent program it started. */
export function stopAllAcp(sig: NodeJS.Signals = 'SIGTERM') {
  for (const c of live) stopTree(c, sig);
}

/** With approvals off there's no one to ask: a step Chief's rules would ask about is refused
 *  (Careful mode's limits included), the way Claude Code's deny rules refuse key files. */
export const allowedUnasked = (tool: string, input: unknown, cwd: string, careful: boolean) => !check(tool, input, cwd, careful).ask;

/** The instructions go in the first message of a session: ACP has no separate place for them. */
export const firstMessage = (system: string, prompt: string) => `<instructions>\n${system.trim()}\n</instructions>\n\n${prompt}`;

/** A step in a few words, for the note when one was refused. */
function describe(tool: string, input: any): string {
  const i = input ?? {};
  return tool === 'Bash' ? `run ${String(i.command ?? '').slice(0, 120)}` : i.file_path ? `${tool.toLowerCase()} ${i.file_path}` : tool;
}

/** One turn of an ACP agent. Same contract as runTurn (server/providers.ts). */
export function runAcpTurn(a: AcpAgent, o: TurnOpts): TurnHandle {
  const emit = (n: Norm) => o.onEvent(n);
  const st = acpState(a.toChief);
  let cost = 0;
  /** The first step refused this turn, and why. */
  let denied = null as { step: string; why: string } | null;
  let stopped = false;
  /** Answers given this turn. OpenCode can ask twice about one step (a write outside the folder:
   *  once for leaving the folder, once for writing), and the user is asked only once. */
  const answered = new Map<string, Promise<{ allow: boolean; message?: string; step?: { tool: string; input: Record<string, unknown> } }>>();
  /** Asks the agent to stop the turn, once a session is running. */
  let stopHandle = () => {};
  const bin = a.bin();
  // No model given: the one chosen in Settings. Never the agent's own default, which may keep what
  // it's sent: only a model switched on.
  o = { ...o, model: o.model || acpModel(a.id) };
  const no = !bin
    ? `${a.name} isn’t set up yet. Set it up in Settings › AI accounts.`
    : !o.model
      ? `No ${a.name} model is switched on. Switch one on in Settings › Models.`
      : a.modelAllowed && !a.modelAllowed(o.model)
        ? `${a.name} won’t run ${o.model}: only its free models are allowed.`
        : (a.folderProblem?.(o.cwd) ?? '');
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
    a,
    bin,
    o.cwd,
    async (method, params) => {
      if (method !== 'session/request_permission') throw new Error(`${method} isn’t offered`);
      const options: { optionId: string; kind: string }[] = Array.isArray(params?.options) ? params.options : [];
      const pick = (kind: string) => ({ outcome: { outcome: 'selected', optionId: options.find((x) => x.kind === kind)?.optionId ?? (kind === 'allow_once' ? 'once' : 'reject') } });
      const call = a.toChief(params?.toolCall ?? {});
      const id = String(params?.toolCall?.toolCallId ?? '');
      const steps = call.parts ?? [call];
      // Unrestricted: no checks, as for every other provider. Approvals off: no one is asked, so what
      // the rules would ask about is refused. Otherwise Chief's rules and approval inbox decide. A
      // call that does several things is allowed only if each is; each part is its own request, so
      // an answer about one part never counts for another.
      const one = async (s: (typeof steps)[number], n: number) =>
        o.autonomy === 'full'
          ? { allow: true }
          : o.permit
            ? o.permit(s.tool, s.input, steps.length > 1 ? `${id}#${n}` : id)
            : { allow: allowedUnasked(s.tool, s.input, o.cwd, o.autonomy === 'edits') };
      const decide = async (): Promise<{ allow: boolean; message?: string; step?: (typeof steps)[number] }> => {
        if (call.fixed === 'refuse') return { allow: false, message: 'Chief never allows this step' };
        if (call.fixed === 'allow') return { allow: true };
        for (const [n, s] of steps.entries()) {
          const r = await one(s, n);
          if (!r.allow) return { ...r, step: s };
        }
        return { allow: true };
      };
      const key = `${id}\n${call.tool}\n${JSON.stringify(call.input)}`;
      if (!id || !answered.has(key)) answered.set(key, decide());
      const answer = await answered.get(key)!;
      const what = answer.step ?? call;
      if (!answer.allow && !denied) denied = { step: describe(what.tool, what.input), why: (answer.message ?? '').trim().slice(0, 300) };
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
    if (!sessionId) throw new Error(`${a.name} didn’t start a session.`);
    emit({ kind: 'session', sessionId });
    if (a.approvalOption) {
      // Asking must be on in this session, whatever the agent's own settings say: turn auto-approve
      // off and check the agent says so, or don't run.
      // A true/false option is sent with its type; without it, ACP reads the value as a choice's name.
      const r = await conn.call('session/set_config_option', { sessionId, configId: a.approvalOption, type: 'boolean', value: false });
      const opt = Array.isArray(r?.configOptions) ? r.configOptions.find((x: any) => x?.id === a.approvalOption) : null;
      if (opt?.currentValue !== false) throw new Error(`${a.name} didn’t confirm it will ask before each step, so Chief stopped it.`);
    }
    if (o.model) await conn.call('session/set_config_option', { sessionId, configId: 'model', value: o.model });
    if (o.model) emit({ kind: 'model', model: o.model });
    stopHandle = () => conn.notify('session/cancel', { sessionId });
    const r = await conn.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: fresh ? firstMessage(o.systemPrompt, o.prompt) : o.prompt }] });
    flushText(st, toEvent);
    const u = r?.usage ?? {};
    const usage = { input: Number(u.inputTokens) || 0, output: Number(u.outputTokens) || 0, cacheRead: Number(u.cachedReadTokens) || 0 };
    const why = String(r?.stopReason ?? '');
    // A refused step: say which one, so Chief can decide what next. OpenCode ends its turn there;
    // Cline carries on without it, and its report may not mention it.
    const refused = denied ? `the step “${denied.step}” wasn’t allowed${denied.why ? ` (${denied.why})` : ''}` : '';
    const text =
      why === 'cancelled' && denied
        ? `${st.last ? `${st.last}\n\n` : ''}Stopped: ${refused}. ${a.name} ends its turn when a step is refused.`
        : why === 'max_tokens'
          ? `${st.last}\n\n(It ran out of room for its answer.)`.trim()
          : denied
            ? `${st.last}\n\n(Chief note: ${refused}, so ${a.name} went on without it.)`.trim()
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

// ---- Health: installed, which version, and the models it offers today (asked from a new session,
// which lists them; kept for half an hour).
const models = new Map<AcpId, { at: number; list: ReturnType<AcpAgent['models']> }>();
const MODELS_FOR = 30 * 60_000;

function version(a: AcpAgent, bin: string): Promise<string> {
  return new Promise((resolve) =>
    execFile(bin, ['--version'], { env: a.env(), timeout: 20_000 }, (e, out) =>
      resolve(
        e
          ? ''
          : String(out)
              .trim()
              .replace(new RegExp(`^${a.id}\\s+v?`, 'i'), ''),
      ),
    ),
  );
}

async function listModels(a: AcpAgent, bin: string): Promise<ReturnType<AcpAgent['models']>> {
  const dir = a.probeDir();
  const conn = connect(
    a,
    bin,
    dir,
    async () => ({ outcome: { outcome: 'cancelled' } }),
    () => {},
  );
  try {
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${a.name} didn’t answer`)), 30_000).unref());
    await Promise.race([conn.call('initialize', INIT), timeout]);
    const s = await Promise.race([conn.call('session/new', { cwd: dir, mcpServers: [] }), timeout]);
    void conn.call('session/close', { sessionId: s?.sessionId }).catch(() => {});
    return a.models(s?.configOptions);
  } finally {
    setTimeout(() => stopTree(conn.child), 300).unref();
  }
}

export async function acpHealth(a: AcpAgent, refresh = false): Promise<ProviderHealth> {
  const bin = a.bin();
  if (!bin) return { installed: false, loggedIn: false, version: '', detail: 'Not set up', catalog: [] };
  const v = await version(a, bin);
  if (!v) return { installed: true, loggedIn: false, version: '', detail: `${a.name} is installed but doesn’t start. Set it up again.`, catalog: [] };
  let known = models.get(a.id) ?? { at: 0, list: [] };
  if (refresh || !known.list.length || Date.now() - known.at > MODELS_FOR) {
    try {
      known = { at: Date.now(), list: await listModels(a, bin) };
      models.set(a.id, known);
    } catch (e: any) {
      if (a.signIn && /authenticat/i.test(String(e?.message ?? e))) {
        models.delete(a.id);
        return { installed: true, loggedIn: false, version: `${a.name} ${v}`, detail: 'Not signed in', needsSignIn: true, catalog: [] };
      }
      if (!known.list.length) return { installed: true, loggedIn: false, version: v, detail: `Couldn’t list ${a.name}’s ${a.modelsWord}: ${e?.message ?? e}`, catalog: [] };
    }
  }
  const n = known.list.length;
  return {
    installed: true,
    loggedIn: n > 0,
    version: `${a.name} ${v}`,
    detail: n ? a.ready(n) : `${a.name} offers no ${a.modelsWord} right now`,
    catalog: known.list,
  };
}

// ---- Signing in over ACP: `authenticate` with the agent's method. The agent prints a code and a
// page while it waits (Cline: a device code); the screen shows them, the person signs in in their
// browser, and the agent finishes. One sign-in at a time per agent, given up after 15 minutes.
const SIGN_IN_FOR = 15 * 60_000;
const signingIn = new Map<AcpId, Promise<{ code: string; url: string }>>();

export function startSignIn(a: AcpAgent, afterSignIn: () => Promise<void>): Promise<{ code: string; url: string }> {
  const now = signingIn.get(a.id);
  if (now) return now;
  const how = a.signIn;
  const bin = a.bin();
  if (!how) return Promise.reject(new Error(`${a.name} needs no sign-in.`));
  if (!bin) return Promise.reject(new Error(`${a.name} isn’t set up yet.`));
  const conn = connect(
    a,
    bin,
    a.probeDir(),
    async () => ({ outcome: { outcome: 'cancelled' } }),
    () => {},
  );
  let link: Promise<{ code: string; url: string }> | null = null;
  const end = () => {
    // Only this attempt's: a later one may have started since.
    if (signingIn.get(a.id) === link) signingIn.delete(a.id);
    setTimeout(() => stopTree(conn.child), 300).unref();
  };
  setTimeout(end, SIGN_IN_FOR).unref();
  link = (async () => {
    await conn.call('initialize', INIT);
    const done = conn.call('authenticate', { methodId: how.method });
    done.then(
      async () => {
        end();
        models.delete(a.id);
        await afterSignIn();
      },
      () => end(),
    );
    // The code shows up on the agent's error output within a few seconds.
    for (let waited = 0; waited < 30_000; waited += 250) {
      const l = how.link(conn.stderr());
      if (l) return l;
      if (conn.child.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`${a.name} didn’t give a sign-in code. Try again.`);
  })();
  link.catch(end);
  signingIn.set(a.id, link);
  return link;
}

/** Settings › AI accounts: set an agent up (download its pinned copy), sign in, then look again. */
export function acpRouter(afterSetup: () => Promise<void>) {
  const r = express.Router({ caseSensitive: true });
  r.post('/acp/:id/signin', async (req, res) => {
    const id = req.params.id;
    if (!isAcpId(id)) return void res.status(404).json({ error: 'Unknown agent' });
    try {
      res.json(await startSignIn(ACP[id], afterSetup));
    } catch (e: any) {
      res.status(400).json({ error: e?.message ?? String(e) });
    }
  });
  r.post('/acp/:id/setup', async (req, res) => {
    const id = req.params.id;
    if (!isAcpId(id)) return void res.status(404).json({ error: 'Unknown agent' });
    try {
      await ACP[id].install();
      models.delete(id);
      await afterSetup();
      res.json({ ok: true });
    } catch (e: any) {
      res.status(400).json({ error: e?.message ?? String(e) });
    }
  });
  return r;
}
