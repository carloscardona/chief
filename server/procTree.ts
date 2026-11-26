// What Stop has to reach: an agent and everything it started. Most of that shares the agent's
// process group, but Claude Code runs background commands in a group of their own, so a group
// signal alone misses them (a loop started with `&` kept running after Stop). So when Stop is
// pressed, the agent's whole process tree is read first, and every group in it is signalled.
import { execFileSync } from 'node:child_process';

export interface Proc {
  pid: number;
  ppid: number;
  pgid: number;
}

export function listProcs(): Proc[] {
  try {
    return execFileSync('ps', ['-ax', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8', timeout: 5000 })
      .split('\n')
      .map((l) => l.trim().split(/\s+/).map(Number))
      .filter((n) => n.length === 3 && n.every((x) => Number.isInteger(x) && x > 0))
      .map(([pid, ppid, pgid]) => ({ pid, ppid, pgid }));
  } catch {
    return [];
  }
}

/** Everything `root` started, however deep, in a list of processes. */
export function descendantsOf(root: number, procs: Proc[]): Proc[] {
  const kids = new Map<number, Proc[]>();
  for (const p of procs) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
  const out: Proc[] = [];
  const todo = [root];
  const seen = new Set<number>([root]);
  while (todo.length) {
    for (const k of kids.get(todo.pop()!) ?? []) {
      if (seen.has(k.pid)) continue;
      seen.add(k.pid);
      out.push(k);
      todo.push(k.pid);
    }
  }
  return out;
}

let ownGroup = 0;
function chiefsGroup(procs: Proc[]) {
  ownGroup ||= procs.find((p) => p.pid === process.pid)?.pgid ?? 0;
  return ownGroup;
}

/** The process groups to signal for an agent whose CLI is `root` (started in a group of its own):
 *  its group, and the group of anything it started that moved to another one. Never Chief's own
 *  group, nor the system's. */
export function groupsOf(root: number, procs: Proc[] = listProcs()): number[] {
  const mine = chiefsGroup(procs);
  const groups = new Set<number>([root, ...descendantsOf(root, procs).map((p) => p.pgid)]);
  return [...groups].filter((g) => g > 1 && g !== mine);
}

export function signalGroups(groups: number[], sig: NodeJS.Signals) {
  for (const g of groups) {
    try {
      process.kill(-g, sig);
    } catch {
      /* already gone */
    }
  }
}
