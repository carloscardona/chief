// Keeps Chief's own log (~/.chief/logs/chief.log) from growing forever.
//
// The Mac app and the login item (scripts/autostart.sh) both send the server's output there, and
// both hold the file open in append mode. Renaming it wouldn't help (they'd keep writing to the
// renamed file), so once it passes LOG_MAX the last LOG_MAX of it is copied to chief.log.1 (the
// older copy moves to chief.log.2) and the file is emptied in place. The next line written goes to
// the top of the now-empty file. A line written during the copy itself can be lost.
import fs from 'node:fs';
import path from 'node:path';

export const LOG_MAX = 20 * 1024 * 1024;
/** Older copies kept beside the log: chief.log.1 (newest) … chief.log.N. */
export const LOG_KEEP = 2;
const CHECK_EVERY = 10 * 60_000;

export const logFile = (home: string) => path.join(home, 'logs', 'chief.log');

/** Moves the log aside if it's over `max` bytes. Returns whether it did. */
export function trimLog(file: string, max = LOG_MAX, keep = LOG_KEEP): boolean {
  let size: number;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return false;
    size = st.size;
  } catch {
    return false;
  }
  if (size <= max || keep < 1) return false;
  for (let i = keep - 1; i >= 1; i--) {
    try {
      fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    } catch {}
  }
  // Only the end of the file is kept, starting at a whole line, so an old copy is never over `max`
  // either (the first trim of a log that grew for months would otherwise copy all of it).
  const fd = fs.openSync(file, 'r');
  try {
    const start = size - max;
    const buf = Buffer.alloc(max);
    const n = fs.readSync(fd, buf, 0, max, start);
    let from = 0;
    if (start > 0) {
      const nl = buf.indexOf(10);
      from = nl >= 0 && nl < n ? nl + 1 : 0;
    }
    fs.writeFileSync(`${file}.1`, buf.subarray(from, n));
  } finally {
    fs.closeSync(fd);
  }
  fs.truncateSync(file, 0);
  return true;
}

/** Trims the log now and every few minutes while Chief runs. */
export function keepLogTrimmed(home: string): void {
  const file = logFile(home);
  const run = () => {
    try {
      if (trimLog(file)) console.log(`[chief] log was over ${LOG_MAX / 1024 / 1024} MB: the end of it is now in ${path.basename(file)}.1`);
    } catch (e: any) {
      console.error('[chief] could not trim the log:', e?.message ?? e);
    }
  };
  run();
  setInterval(run, CHECK_EVERY).unref();
}
