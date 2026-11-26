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
// keeps running itself (ignoring SIGTERM too) or exits straight away. In "group" mode the child
// first moves to a process group of its own, as Claude Code does with background commands.
fs.writeFileSync(
  path.join(bin, 'own-group'),
  `#!/usr/bin/perl
setpgrp(0, 0);
$SIG{TERM} = 'IGNORE';
open(my $f, '>', $ENV{STOP_PIDFILE}); print $f $$; close $f;
sleep 1 while 1;
`,
  { mode: 0o755 },
);
// Like `sh -c 'loop' &` in Claude Code: its shell (a group leader) exits at once, so the loop is
// left with launchd as its parent, in a group whose leader is gone.
fs.writeFileSync(
  path.join(bin, 'orphan'),
  `#!/usr/bin/perl
setpgrp(0, 0);
exit 0 if fork();
$SIG{TERM} = 'IGNORE';
sleep 1 while getppid() != 1;
open(my $f, '>', $ENV{STOP_PIDFILE}); print $f $$; close $f;
sleep 1 while 1;
`,
  { mode: 0o755 },
);
fs.writeFileSync(
  path.join(bin, 'claude'),
  `#!/bin/sh
cat > /dev/null
if [ "$STOP_MODE" = orphan ] || [ "$STOP_MODE" = orphan-exit ]; then orphan; elif [ "$STOP_MODE" = group ]; then own-group & else sh -c 'echo $$ > "$STOP_PIDFILE"; trap "" TERM; while :; do sleep 0.1; done' & fi
[ "$STOP_MODE" = exit ] || [ "$STOP_MODE" = orphan-exit ] && exit 0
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

// ---- A background command in a process group of its own (Claude Code's `&` and background shells)
process.env.CHIEF_CLOSE_WAIT_MS = '500';
process.env.STOP_MODE = 'group';
const d = runTurn(opts);
const pidD = await childPid();
const { execFileSync } = await import('node:child_process');
const pgidOf = (pid: number) => Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim());
t('the background command is in a group of its own, not the agent’s', alive(pidD) && pgidOf(pidD) === pidD, pgidOf(pidD));
d.stop();
t('Stop still reaches it, and kills it after the grace period', await gone(pidD, 2000));
t('…and the turn ends', await within(d.done, 3000));

// ---- A `cmd &` that was orphaned straight away (what the hands-on check showed surviving Stop)
process.env.STOP_MODE = 'orphan';
const e = runTurn(opts);
const pidE = await childPid();
const ppidOf = (pid: number) => Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).trim());
t('the background loop has no parent left (launchd took it)', alive(pidE) && ppidOf(pidE) === 1, ppidOf(pidE));
e.stop();
t('Stop still finds it (orphaned, started this turn, in the agent’s folder) and kills it', await gone(pidE, 3000));
t('…and the turn ends', await within(e.done, 3000));

// ---- A turn that ends by itself also stops what its `cmd &` left behind
process.env.STOP_MODE = 'orphan-exit';
const f = runTurn(opts);
const pidF = await childPid();
t('the turn ends by itself, leaving an orphaned loop', await within(f.done, 3000));
t('…which is stopped with the turn', await gone(pidF, 3000));

// ---- Whose groups are signalled
const { groupsOf, strayGroups, etimeSeconds } = await import('./procTree.ts');
const own = pgidOf(process.pid);
const fake = [
  { pid: 500, ppid: 1, pgid: 500, age: 60 }, // the agent's CLI
  { pid: 501, ppid: 500, pgid: 500, age: 60 }, // a tool it ran
  { pid: 502, ppid: 501, pgid: 502, age: 60 }, // a background command in its own group
  { pid: 503, ppid: 502, pgid: 502, age: 60 },
  { pid: 504, ppid: 500, pgid: own, age: 60 }, // something that ended up in Chief's own group
  { pid: 600, ppid: 1, pgid: 600, age: 60 }, // another program on the Mac
  { pid: process.pid, ppid: 1, pgid: own, age: 60 },
];
const groups = groupsOf(500, fake).sort();
t('the agent’s group and its background groups are signalled', groups.join() === '500,502', groups);
t('Chief’s own group and unrelated programs never are', !groups.includes(own) && !groups.includes(600) && !groups.includes(1));

// Left behind without a parent: only those started this turn, in the agent's folder.
const now = Date.now();
const turnStart = now - 30_000;
const procs = [
  { pid: 700, ppid: 1, pgid: 699, age: 20 }, // started this turn, in the folder: a stray
  { pid: 701, ppid: 1, pgid: 701, age: 20 }, // started this turn, elsewhere
  { pid: 702, ppid: 1, pgid: 702, age: 3600 }, // in the folder, but running since before the turn
  { pid: 703, ppid: 55, pgid: 703, age: 10 }, // in the folder, but still has a parent (your terminal)
  { pid: 704, ppid: 1, pgid: own, age: 10 }, // in Chief's own group
  { pid: process.pid, ppid: 1, pgid: own, age: 99 },
];
fs.mkdirSync(path.join(home, 'src'), { recursive: true });
const where = new Map([
  [700, path.join(home, 'src')],
  [701, '/tmp'],
  [702, home],
  [703, home],
  [704, home],
]);
const strays = strayGroups(home, turnStart, procs, (pids) => new Map(pids.filter((p) => where.has(p)).map((p) => [p, where.get(p)!])), now);
t('only parentless programs from this turn in the agent’s folder count as left behind', strays.join() === '699', strays);
const shared = strayGroups(home, turnStart, procs, (pids) => new Map(pids.filter((p) => where.has(p)).map((p) => [p, where.get(p)!])), now, now - 25_000);
t('with another agent in the same folder since earlier, what started after that is left alone (it could be theirs)', shared.length === 0, shared);
const everywhere = new Map(procs.map((p) => [p.pid, '/'] as [number, string]));
t(
  'the root and home folders are never swept (apps opened from the Dock have no parent either)',
  strayGroups('/', turnStart, procs, () => everywhere, now).length === 0 && strayGroups(os.homedir(), turnStart, procs, () => everywhere, now).length === 0,
);
t('ps elapsed times are read right', etimeSeconds('05') === 5 && etimeSeconds('01:05') === 65 && etimeSeconds('02:01:05') === 7265 && etimeSeconds('1-00:00:10') === 86410);

for (const pid of [pidA, pidB, pidC, pidD, pidE, pidF]) if (alive(pid)) process.kill(pid, 'SIGKILL');
fs.rmSync(home, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
