// Run with: npx tsx server/nogit.test.ts
// A Mac without Apple's command line tools has no git, so agents' changes can't be snapshotted for
// undo. Chief says so plainly (with a button to install them) and notices once they're installed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-nogit-test-'));
process.env.CHIEF_HOME = home;
const { hasGit, snapshot, NoGit } = await import('./checkpoints.ts');
const { ACTIONS, isAction } = await import('./setup.ts');

const folder = path.join(home, 'work');
fs.mkdirSync(folder);
fs.writeFileSync(path.join(folder, 'a.txt'), 'hi');

// No git (and no xcode-select) anywhere on the PATH.
const realPath = process.env.PATH;
process.env.PATH = path.join(home, 'empty');
t('without the tools: no git', !(await hasGit()));
const err = await snapshot(folder, 'before').then(
  () => null,
  (e) => e,
);
t('a snapshot says why, as NoGit', err instanceof NoGit, String(err));

// Installed later: noticed without restarting Chief.
process.env.PATH = realPath;
t('once installed, git is found', await hasGit());
t('… and snapshots work', /^[0-9a-f]{40}$/.test(await snapshot(folder, 'before')));

t('the install button runs Apple’s installer', isAction('devtools-install') && ACTIONS['devtools-install'].command === 'xcode-select --install');

fs.rmSync(home, { recursive: true, force: true });
if (fails) process.exit(1);
