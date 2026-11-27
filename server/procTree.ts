// What Stop has to reach: an agent and everything it started. Most of that shares the agent's
// process group, but Claude Code runs background commands in a group of their own, so a group
// signal alone misses them. So when Stop is pressed, the agent's whole process tree is read first
// and every group in it is signalled. A command ending in `&` is orphaned at once (its shell exits,
// its parent becomes launchd), which no tree reaches: those are found as programs left without a
// parent that started during the turn and run in the agent's folder (strays below).
// While the turn runs, its processes are also recorded every second (TurnProcs), so a helper that
// later leaves the folder or its group is still reached by its recorded pid, and a program seen with
// a parent of its own (yours, started in the same folder) is never taken for a stray.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface Proc {
  pid: number;
  ppid: number;
  pgid: number;
  /** Seconds since it started. */
  age: number;
}

/** ps's elapsed time, [[dd-]hh:]mm:ss, in seconds. */
export function etimeSeconds(s: string): number {
  const [d, rest] = s.includes('-') ? s.split('-') : ['0', s];
  return (
    rest
      .split(':')
      .map(Number)
      .reduce((t, x) => t * 60 + x, 0) +
    Number(d) * 86400
  );
}

export function listProcs(): Proc[] {
  try {
    return execFileSync('ps', ['-ax', '-o', 'pid=,ppid=,pgid=,etime='], { encoding: 'utf8', timeout: 5000 })
      .split('\n')
      .map((l) => l.trim().split(/\s+/))
      .filter((f) => f.length === 4 && f.slice(0, 3).every((x) => /^\d+$/.test(x)))
      .map(([pid, ppid, pgid, etime]) => ({ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), age: etimeSeconds(etime) }));
  } catch {
    return [];
  }
}

/** lsof -Fpn output: each pid's working folder. */
export function parseFolders(text: string): Map<number, string> {
  const out = new Map<number, string>();
  let pid = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid) out.set(pid, line.slice(1));
  }
  return out;
}

/** Each process's working folder, for a few pids. */
function folders(pids: number[]): Map<number, string> {
  if (!pids.length) return new Map();
  try {
    return parseFolders(execFileSync('lsof', ['-a', '-d', 'cwd', '-p', pids.join(','), '-Fpn'], { encoding: 'utf8', timeout: 5000 }));
  } catch (e: any) {
    // Without lsof no folder can be read, so nothing a `cmd &` left behind is found: say so.
    if (e?.code === 'ENOENT') {
      if (!lsofMissingSaid) console.error(`[chief] ${LSOF_MISSING}`);
      lsofMissingSaid = true;
      return new Map();
    }
    // lsof exits 1 when one of the pids is gone; what it printed still counts.
    return parseFolders(String(e?.stdout ?? ''));
  }
}
export const LSOF_MISSING = 'lsof isn’t installed, so Stop can’t find programs an agent left running without a parent in its folder.';
let lsofMissingSaid = false;

const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const inside = (p: string, dir: string) => p === dir || p.startsWith(dir + path.sep);

/** Programs an agent left behind: no parent any more (launchd took them), started since `since`
 *  (the turn's start, ms), and running in the agent's folder. Their groups, never Chief's own.
 *  `before`: another agent's turn in the same folder began then, so anything started from then on
 *  could be that agent's, and is left alone. */
export function strayGroups(
  folder: string,
  since: number,
  procs: Proc[] = listProcs(),
  cwdOf: (pids: number[]) => Map<number, string> = folders,
  now = Date.now(),
  before = Infinity,
  notOurs: (p: Proc) => boolean = () => false,
): number[] {
  const mine = chiefsGroup(procs);
  const started = (p: Proc) => now - p.age * 1000;
  const orphans = procs.filter((p) => p.ppid === 1 && p.pid !== process.pid && started(p) >= since - 2000 && started(p) < before - 1000 && !notOurs(p));
  if (!orphans.length) return [];
  const dir = real(folder);
  // Apps opened from the Dock or Finder have no parent either: never sweep folders that broad.
  if (dir === path.parse(dir).root || dir === real(os.homedir())) return [];
  const cwd = cwdOf(orphans.map((p) => p.pid));
  const groups = orphans.filter((p) => cwd.has(p.pid) && inside(real(cwd.get(p.pid)!), dir)).map((p) => p.pgid);
  return [...new Set(groups)].filter((g) => g > 1 && g !== mine);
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

/** One turn's processes, recorded as it runs: everything the agent's CLI (`root`) started, kept by
 *  pid and start time even after it's orphaned, moves to a group of its own or changes folder; and
 *  programs seen with a living parent outside the agent's tree (someone else's), so the folder sweep
 *  never takes them. A pid is matched with its start time, so a reused pid isn't mistaken for one. */
export class TurnProcs {
  private ours = new Map<number, number>();
  private others = new Map<number, number>();
  /** The CLI has exited: its pid may belong to something else from now on (its group, which what it
   *  left keeps, is still signalled). */
  rootExited = false;
  constructor(
    readonly root: number,
    readonly since: number,
  ) {}

  private static has(m: Map<number, number>, p: Proc, now: number) {
    const at = m.get(p.pid);
    return at !== undefined && Math.abs(at - (now - p.age * 1000)) < 2000;
  }
  /** The root and the recorded processes still alive. */
  private living(procs: Proc[], now: number) {
    return [...(this.rootExited ? [] : [this.root]), ...procs.filter((p) => TurnProcs.has(this.ours, p, now)).map((p) => p.pid)];
  }

  record(procs: Proc[] = listProcs(), now = Date.now()) {
    const alive = new Set(procs.map((p) => p.pid));
    for (const m of [this.ours, this.others]) for (const pid of m.keys()) if (!alive.has(pid)) m.delete(pid);
    for (const r of this.living(procs, now)) for (const p of descendantsOf(r, procs)) this.ours.set(p.pid, now - p.age * 1000);
    const tree = new Set(this.living(procs, now));
    for (const p of procs) {
      if (p.ppid > 1 && !tree.has(p.ppid) && !tree.has(p.pid) && now - p.age * 1000 >= this.since - 2000) this.others.set(p.pid, now - p.age * 1000);
    }
  }

  /** Seen with a parent outside the agent's tree: not the agent's, wherever it runs. */
  notOurs(p: Proc, now = Date.now()) {
    return TurnProcs.has(this.others, p, now) && !TurnProcs.has(this.ours, p, now);
  }

  /** The groups to signal: those of the recorded processes still alive and of everything they and the
   *  root started since. Never Chief's own group, nor the system's. */
  groups(procs: Proc[] = listProcs(), now = Date.now()): number[] {
    const mine = chiefsGroup(procs);
    const out = new Set<number>([this.root]);
    for (const r of this.living(procs, now)) {
      const self = procs.find((p) => p.pid === r);
      if (self) out.add(self.pgid);
      for (const p of descendantsOf(r, procs)) out.add(p.pgid);
    }
    return [...out].filter((g) => g > 1 && g !== mine);
  }
}
