// Installing an ACP agent's program: npm, from the Node Chief runs on, into Chief's folder. Only the
// pinned version is fetched, and no install scripts run.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { workerEnv } from './workerEnv.ts';

const running = new Map<string, Promise<string>>();

/** Installs `spec` (name@version) into `dir`, then gives the program `bin()` finds. */
export function npmInstall(name: string, dir: string, spec: string, bin: () => string): Promise<string> {
  const now = running.get(dir);
  if (now) return now;
  const p = new Promise<string>((resolve, reject) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: `chief-${path.basename(path.dirname(dir))}`, private: true }));
    const nodeDir = path.dirname(process.execPath);
    const env = { ...workerEnv([]), PATH: `${nodeDir}:${process.env.PATH ?? '/usr/bin:/bin'}` };
    execFile('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--save-exact', spec], { cwd: dir, env, timeout: 600_000, maxBuffer: 4 << 20 }, (err, _out, errOut) => {
      const b = bin();
      if (err || !b)
        return reject(
          new Error(
            `Couldn’t download ${name}: ${String(errOut || err?.message || 'not found after installing')
              .trim()
              .slice(-400)}`,
          ),
        );
      resolve(b);
    });
  }).finally(() => running.delete(dir));
  running.set(dir, p);
  return p;
}
