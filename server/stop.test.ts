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
fs.writeFileSync(
  path.join(bin, 'claude'),
  `#!/bin/sh
cat > /dev/null
if [ "$STOP_MODE" = group ]; then own-group & else sh -c 'echo $$ > "$STOP_PIDFILE"; trap "" TERM; while :; do sleep 0.1; done' & fi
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

// ---- Whose groups are signalled
const { groupsOf } = await import('./procTree.ts');
const own = pgidOf(process.pid);
const fake = [
  { pid: 500, ppid: 1, pgid: 500 }, // the agent's CLI
  { pid: 501, ppid: 500, pgid: 500 }, // a tool it ran
  { pid: 502, ppid: 501, pgid: 502 }, // a background command in its own group
  { pid: 503, ppid: 502, pgid: 502 },
  { pid: 504, ppid: 500, pgid: own }, // something that ended up in Chief's own group
  { pid: 600, ppid: 1, pgid: 600 }, // another program on the Mac
  { pid: process.pid, ppid: 1, pgid: own },
];
const groups = groupsOf(500, fake).sort();
t('the agent’s group and its background groups are signalled', groups.join() === '500,502', groups);
t('Chief’s own group and unrelated programs never are', !groups.includes(own) && !groups.includes(600) && !groups.includes(1));

for (const pid of [pidA, pidB, pidC, pidD]) if (alive(pid)) process.kill(pid, 'SIGKILL');
fs.rmSync(home, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
