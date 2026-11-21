// A yes asked on the Mac's screen. Programs on this Mac, Chief's own agents among them, can call
// Chief's API just like the app can, so turning safety off isn't done on an API call alone: a
// dialog asks first, and only someone at the Mac can answer it. (Agents can't drive other apps
// without approval: osascript and the like always ask.)
import { execFile } from 'node:child_process';

const WAIT_S = 120;

/** True if the user pressed the confirm button. False if they cancelled, it timed out, or no dialog could be shown. */
export function confirmOnMac(message: string, confirm: string): Promise<boolean> {
  // Tests and demo mode have nobody at the screen.
  if (process.env.CHIEF_CONFIRM === 'yes') return Promise.resolve(true);
  if (process.env.CHIEF_CONFIRM === 'no' || process.env.CHIEF_MOCK === '1') return Promise.resolve(process.env.CHIEF_MOCK === '1');
  const q = (s: string) => `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
  const script = `display dialog ${q(message)} with title "Chief" buttons {"Cancel", ${q(confirm)}} default button "Cancel" cancel button "Cancel" with icon caution giving up after ${WAIT_S}`;
  return new Promise((resolve) => {
    execFile('osascript', ['-e', script], { timeout: (WAIT_S + 10) * 1000 }, (err, stdout) => {
      if (err) return resolve(false);
      const out = String(stdout);
      resolve(out.includes(`button returned:${confirm}`) && !/gave up:true/.test(out));
    });
  });
}
