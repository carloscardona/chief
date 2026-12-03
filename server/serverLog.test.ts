// Run with: npx tsx server/serverLog.test.ts
// Chief's own log (serverLog.ts) stays bounded: past its limit the end of it moves to chief.log.1,
// older copies shift along, and whoever is writing to it carries on at the top of the empty file.
// Also checks the Mac app opens the log for appending (mac/Sources/Chief/LogFile.swift), which
// that relies on; that part needs macOS and swiftc.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-serverlog-test-'));
process.env.CHIEF_HOME = home;

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const { trimLog, logFile, LOG_MAX, LOG_KEEP } = await import('./serverLog.ts');
const file = logFile(home);
fs.mkdirSync(path.dirname(file), { recursive: true });
const read = (f: string) => fs.readFileSync(f, 'utf8');
const lines = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix} line ${i}\n`).join('');

t('the log lives in logs/chief.log under Chief’s folder', file === path.join(home, 'logs', 'chief.log'));
t('the limit is 20 MB, with two older copies', LOG_MAX === 20 * 1024 * 1024 && LOG_KEEP === 2);
t('no log yet: nothing to do', trimLog(file, 1000) === false && !fs.existsSync(file));

// A writer that keeps the file open, as the Mac app and launchd do.
const fd = fs.openSync(file, 'a');
fs.writeSync(fd, lines('first', 10));
t('a log under the limit is left alone', trimLog(file, 1000) === false && read(file) === lines('first', 10));

fs.writeSync(fd, lines('first', 100));
const before = fs.statSync(file).size;
t('a log over the limit is trimmed', trimLog(file, 1000) === true, before);
t('the log itself is empty afterwards', fs.statSync(file).size === 0);
const one = read(`${file}.1`);
t('chief.log.1 holds no more than the limit', one.length <= 1000, one.length);
t('chief.log.1 starts at a whole line', /^first line \d+\n/.test(one), one.slice(0, 20));
t('chief.log.1 ends with the last line written', one.endsWith('first line 99\n'));

fs.writeSync(fd, 'after the trim\n');
const now = fs.readFileSync(file);
t('the open writer carries on at the top, with no gap', now.toString() === 'after the trim\n' && !now.includes(0), now.length);

fs.writeSync(fd, lines('second', 100));
trimLog(file, 1000);
t('the older copy moves to chief.log.2', read(`${file}.2`) === one);
t('chief.log.1 has the newer lines', read(`${file}.1`).endsWith('second line 99\n'));

fs.writeSync(fd, lines('third', 100));
trimLog(file, 1000);
t('no more than two older copies are kept', !fs.existsSync(`${file}.3`) && read(`${file}.2`).endsWith('second line 99\n'));
t('and the newest is chief.log.1', read(`${file}.1`).endsWith('third line 99\n'));
fs.closeSync(fd);

// A log with one huge line still gets trimmed (the copy starts mid-line rather than being empty).
fs.writeFileSync(file, 'x'.repeat(5000));
trimLog(file, 1000);
t('a single long line is cut to the limit', read(`${file}.1`).length === 1000 && fs.statSync(file).size === 0);

// The Mac app's side: its handle must be in append mode, or after a trim its next write lands at the
// old offset and leaves the file full of empty bytes.
const hasSwift = (() => {
  if (process.platform !== 'darwin') return false;
  try {
    execFileSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!hasSwift) {
  console.log('skip  the Mac app check needs macOS and swiftc');
} else {
  const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-serverlog-swift-'));
  const target = path.join(dir, 'chief.log');
  fs.writeFileSync(
    path.join(dir, 'main.swift'),
    `
import Foundation
let path = CommandLine.arguments[1]
let h = LogFile.open(path)!
h.write("one two three\\n".data(using: .utf8)!)
truncate(path, 0)
h.write("after\\n".data(using: .utf8)!)
try? h.close()
`,
  );
  execFileSync('xcrun', ['swiftc', '-o', path.join(dir, 'check'), path.join(root, 'mac/Sources/Chief/LogFile.swift'), path.join(dir, 'main.swift')], { stdio: 'inherit' });
  fs.writeFileSync(target, 'earlier\n');
  execFileSync(path.join(dir, 'check'), [target]);
  const got = fs.readFileSync(target);
  t('the Mac app writes at the end of the log, even after it was emptied', got.toString() === 'after\n', got.toString());
  fs.rmSync(dir, { recursive: true, force: true });
}

fs.rmSync(home, { recursive: true, force: true });
if (fails) {
  console.log(`\n${fails} failed`);
  process.exit(1);
}
console.log('\nall passed');
