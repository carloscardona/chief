// Run with: npx tsx server/stop.test.ts
// Stop really stops (providers.ts): a program an agent started that ignores SIGTERM is killed after
// a short grace period, even once the CLI itself has exited, and the turn ends instead of waiting
// forever on output the leftover program holds open. Uses a fake `claude` command written below.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-stop-test-'));
const bin = path.join(home, 'bin');
fs.mkdirSync(bin);
const pidFile = path.join(home, 'child.pid');
process.env.CHIEF_HOME = home;
process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.STOP_PIDFILE = pidFile;
// Agents only see allowlisted variables (workerEnv.ts): grant the fake CLI its own.
process.env.CHIEF_WORKER_ENV = 'STOP_PIDFILE,STOP_MODE';
process.env.CHIEF_KILL_GRACE_MS = '500';
process.env.CHIEF_CLOSE_WAIT_MS = '500';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${JSON.stringify(got)}`);
};

// The fake agent starts a child that ignores SIGTERM and keeps the agent's output open, then either
// keeps running itself (ignoring SIGTERM too) or exits straight away.
fs.writeFileSync(
  path.join(bin, 'claude'),
  `#!/bin/sh
cat > /dev/null
sh -c 'echo $$ > "$STOP_PIDFILE"; trap "" TERM; while :; do sleep 0.1; done' &
[ "$STOP_MODE" = exit ] && exit 0
trap '' TERM
while :; do sleep 0.1; done
`,
  { mode: 0o755 },
);

const { runTurn } = await import('./providers.ts');
const opts: any = { role: 'worker', provider: 'claude', prompt: 'x', systemPrompt: 'x', cwd: home, sessionId: 's', resume: false, autonomy: 'auto', onEvent: () => {} };
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const childPid = async () => {
  for (let i = 0; i < 50 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 100));
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  fs.rmSync(pidFile);
  return pid;
};
const within = <T>(p: Promise<T>, ms: number) => Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);
const gone = async (pid: number, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (!alive(pid)) return true;
  return !alive(pid);
};

// ---- Stop while the agent is working
process.env.STOP_MODE = 'run';
const a = runTurn(opts);
const pidA = await childPid();
t('the agent’s child is running', alive(pidA));
a.stop();
t('a child that ignores SIGTERM is gone within the grace period', await gone(pidA, 2000));
t('…and the turn ends', await within(a.done, 3000));

// ---- The CLI already exited, but left a child holding its output open
process.env.STOP_MODE = 'exit';
const b = runTurn(opts);
const pidB = await childPid();
t('the turn ends even though a leftover program still holds the output', await within(b.done, 3000));
t('…and the leftover is stopped', await gone(pidB, 2000));

// ---- Stop after the CLI exited still reaches what it left running
process.env.CHIEF_CLOSE_WAIT_MS = '60000';
const c = runTurn(opts);
const pidC = await childPid();
await new Promise((r) => setTimeout(r, 300)); // the CLI has exited; its child hasn't
c.stop();
t('Stop after the CLI exited still kills what it left running', await gone(pidC, 2000));
t('…and the turn ends', await within(c.done, 3000));

for (const pid of [pidA, pidB, pidC]) if (alive(pid)) process.kill(pid, 'SIGKILL');
fs.rmSync(home, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
