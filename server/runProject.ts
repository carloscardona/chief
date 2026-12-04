// Seeing what agents built, in one click. A project with a web page gets an Open button: Chief runs
// it and opens it in the user's browser, so nobody is ever told to type `npm start` in Terminal
// (which a fresh Mac can't do: the only Node on it is the one inside Chief.app).
//   - A project with a start script (package.json "start", else "dev") runs with npm, from the
//     Node running Chief, on a free port of this Mac only. Chief waits until the page answers, or
//     until the program prints its own address, and hands that back.
//   - A plain site (an index.html in the folder, or in public/, dist/, build/, out/, site/, docs/)
//     is served read-only by Chief, the same way an agent's browser sees it (browserPreview.ts).
// The user presses the button, so that's their OK to run it. It runs with an agent's environment
// (workerEnv.ts: none of Chief's or the providers' keys), in its own process group, and stops with
// the Stop button or when Chief stops.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import express from 'express';
import { servePreview } from './browserPreview.ts';
import { groupsOf, signalGroups } from './procTree.ts';
import { state } from './store.ts';
import { workerEnv } from './workerEnv.ts';

export type RunPlan = { kind: 'app'; script: string; install: boolean } | { kind: 'site'; root: string } | { kind: 'none' };

/** Folders a plain site's index.html may be in, in the order they're tried. */
export const SITE_FOLDERS = ['', 'public', 'dist', 'build', 'out', 'site', 'docs'];

/** How a project folder would be opened, without running anything. */
export function planFor(dir: string): RunPlan {
  let pkg: any = null;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    /* no package.json, or not one npm could read */
  }
  const scripts = pkg && typeof pkg.scripts === 'object' && pkg.scripts ? pkg.scripts : {};
  const script = typeof scripts.start === 'string' ? 'start' : typeof scripts.dev === 'string' ? 'dev' : '';
  if (script) {
    const deps = Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }).length > 0;
    return { kind: 'app', script, install: deps && !fs.existsSync(path.join(dir, 'node_modules')) };
  }
  for (const f of SITE_FOLDERS) {
    const root = path.join(dir, f);
    if (fs.existsSync(path.join(root, 'index.html'))) return { kind: 'site', root };
  }
  return { kind: 'none' };
}

/** The address a program printed when it started (Vite's "Local: http://localhost:5173/"). */
export function printedAddress(text: string): string | null {
  const m = text.match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})[^\s'"`)]*/);
  if (!m) return null;
  return m[0].replace(/\/\/(localhost|0\.0\.0\.0|\[::1?\])/, '//127.0.0.1').replace(/[.,;]+$/, '');
}

/** The environment a project runs with: an agent's (no keys), Chief's own Node first on the PATH so
 *  npm and node work on a Mac without them, the port to use, and no browser opening by itself. */
export function runEnv(port: number, nodeDir = path.dirname(process.execPath), from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = workerEnv([], from);
  const rest = String(env.PATH ?? '')
    .split(':')
    .filter((d) => d && d !== nodeDir);
  return { ...env, PATH: [nodeDir, ...rest].join(':'), PORT: String(port), HOST: '127.0.0.1', BROWSER: 'none', NODE_ENV: env.NODE_ENV ?? 'development' };
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

/** Whether something answers HTTP at this address (any status counts: it's up). */
export function answers(url: string, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

export interface Running {
  url: string;
  kind: 'app' | 'site';
  startedAt: number;
  stop: () => void;
}

const running = new Map<string, Running>();
const starting = new Map<string, Promise<Running>>();

/** How long a program may take to start (npm install included) before Chief gives up. */
export let START_TIMEOUT = 120_000;
export const setStartTimeout = (ms: number) => void (START_TIMEOUT = ms);

/** The last bit of what the program printed, for when it fails. */
const tail = (s: string, n = 600) => (s.length > n ? '…' + s.slice(-n) : s).trim();

function killTree(child: ChildProcess) {
  if (!child.pid) return;
  try {
    signalGroups(groupsOf(child.pid), 'SIGTERM');
  } catch {
    /* gone */
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    /* gone */
  }
  const pid = child.pid;
  setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }, 3000).unref();
}

/** Run `npm <args>` in `dir`; resolves when it exits. */
function npm(dir: string, args: string[], env: NodeJS.ProcessEnv): { child: ChildProcess; out: () => string } {
  let out = '';
  const child = spawn('npm', args, { cwd: dir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const add = (b: Buffer) => {
    out = (out + b.toString()).slice(-20_000);
  };
  child.stdout?.on('data', add);
  child.stderr?.on('data', add);
  return { child, out: () => out };
}

async function startApp(dir: string, plan: Extract<RunPlan, { kind: 'app' }>): Promise<Running> {
  const port = await freePort();
  const env = runEnv(port);
  if (plan.install) {
    const inst = npm(dir, ['install', '--no-audit', '--no-fund'], env);
    const code = await new Promise<number | null>((resolve) => {
      inst.child.on('exit', resolve);
      inst.child.on('error', () => resolve(-1));
    });
    if (code !== 0) throw new Error(`Getting it ready (npm install) failed:\n${tail(inst.out())}`);
  }
  const run = npm(dir, plan.script === 'start' ? ['start'] : ['run', plan.script], env);
  const ours = `http://127.0.0.1:${port}/`;
  const deadline = Date.now() + START_TIMEOUT;
  let exited: number | null | undefined;
  run.child.on('exit', (c) => (exited = c));
  run.child.on('error', () => (exited = -1));
  try {
    while (Date.now() < deadline) {
      if (exited !== undefined) throw new Error(`It stopped before the page came up${exited ? ` (exit code ${exited})` : ''}:\n${tail(run.out())}`);
      if (await answers(ours)) return made(ours);
      const printed = printedAddress(run.out());
      if (printed && (await answers(printed))) return made(printed);
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(`The page didn't come up within ${Math.round(START_TIMEOUT / 1000)} seconds:\n${tail(run.out())}`);
  } catch (e) {
    killTree(run.child);
    throw e;
  }
  function made(url: string): Running {
    return { url, kind: 'app', startedAt: Date.now(), stop: () => killTree(run.child) };
  }
}

async function startSite(root: string): Promise<Running> {
  const s = await servePreview(root);
  return { url: s.origin + '/', kind: 'site', startedAt: Date.now(), stop: s.close };
}

/** Start the project (or return it if it's already running) and give its address. */
export function openProject(id: string, dir: string): Promise<Running> {
  const have = running.get(id);
  if (have) return Promise.resolve(have);
  const pending = starting.get(id);
  if (pending) return pending;
  const plan = planFor(dir);
  if (plan.kind === 'none') return Promise.reject(new Error('There’s no page to open in this project yet.'));
  const p = (plan.kind === 'app' ? startApp(dir, plan) : startSite(plan.root)).then(
    (r) => {
      starting.delete(id);
      running.set(id, r);
      return r;
    },
    (e) => {
      starting.delete(id);
      throw e;
    },
  );
  starting.set(id, p);
  return p;
}

export function runStatus(id: string, dir: string) {
  const r = running.get(id);
  const plan = planFor(dir);
  return { canOpen: plan.kind !== 'none', kind: plan.kind, starting: starting.has(id), url: r?.url ?? null };
}

export function stopProject(id: string) {
  const r = running.get(id);
  running.delete(id);
  r?.stop();
}

/** Chief is stopping: stop everything it opened. */
export function stopAllProjects() {
  for (const id of [...running.keys()]) stopProject(id);
}

/** The Open and Stop buttons' routes, mounted at /api behind the app's access rules. */
export const runRouter = express.Router({ caseSensitive: true });
const projectDir = (id: string) => {
  const p = state.projects.find((x) => x.id === id);
  if (!p) throw new Error('No such project.');
  return path.resolve(p.path);
};
runRouter.get('/projects/:id/run', (req, res) => {
  try {
    res.json(runStatus(req.params.id, projectDir(req.params.id)));
  } catch (e: any) {
    res.status(404).json({ error: e?.message ?? String(e) });
  }
});
runRouter.post('/projects/:id/run', async (req, res) => {
  try {
    const r = await openProject(req.params.id, projectDir(req.params.id));
    res.json({ url: r.url, kind: r.kind });
  } catch (e: any) {
    res.status(400).json({ error: e?.message ?? String(e) });
  }
});
runRouter.delete('/projects/:id/run', (req, res) => {
  stopProject(req.params.id);
  res.json({ ok: true });
});
