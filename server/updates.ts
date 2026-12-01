// "A new version is available": once a day, the downloaded app asks GitHub for Chief's newest
// release and the app shows a notice with a link to download it. Nothing is installed by itself.
import fs from 'node:fs';
import path from 'node:path';
import { changed, MOCK, state } from './store.ts';

export const REPO = 'carloscardona/chief';
const RELEASES = `https://github.com/${REPO}/releases/`;
const LATEST = process.env.CHIEF_UPDATE_URL || `https://api.github.com/repos/${REPO}/releases/latest`;
const DAY = 86_400_000;

/** The version running now. Running from source (a developer build of the Mac app, or `npm run dev`),
 *  package.json's: the code is whatever is in the folder, newer than the app it was built as. The
 *  downloaded app has no package.json, so it passes its own version. */
export function currentVersion(dir = process.cwd()): string {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
    if (typeof v === 'string' && v) return v;
  } catch {
    // not running from source
  }
  return process.env.CHIEF_VERSION ?? '';
}

/** "0.1.10" is newer than "0.1.9". Anything that isn't a plain version is never newer. */
export function isNewer(latest: string, current: string): boolean {
  const parse = (v: string) => (/^v?\d+(\.\d+){0,3}$/.test(v.trim()) ? v.trim().replace(/^v/, '').split('.').map(Number) : null);
  const a = parse(latest),
    b = parse(current);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

/** Ask GitHub for the newest release. Keeps the last answer if this one fails. */
export async function checkForUpdate(): Promise<void> {
  const u = state.update;
  u.current = currentVersion();
  try {
    const r = await fetch(LATEST, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Chief' }, signal: AbortSignal.timeout(15_000) });
    if (r.status === 404) throw new Error('No releases found (the repository may still be private)');
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    const rel: any = await r.json();
    const tag = typeof rel?.tag_name === 'string' ? rel.tag_name : '';
    const url = typeof rel?.html_url === 'string' && rel.html_url.startsWith(RELEASES) ? rel.html_url : `${RELEASES}latest`;
    const newer = !rel?.draft && !rel?.prerelease && isNewer(tag, u.current);
    u.latest = newer ? tag.replace(/^v/, '') : undefined;
    u.url = newer ? url : undefined;
    u.download = newer ? installer(rel, u.latest!) : undefined;
    u.problem = undefined;
  } catch (e: any) {
    u.problem = e?.name === 'TimeoutError' ? 'GitHub didn’t answer' : String(e?.message ?? e).slice(0, 200);
  }
  u.checkedAt = Date.now();
  changed();
}

/** The release's installer to download: Chief-X.Y.Z.dmg (so the file says its version), else Chief.dmg.
 *  Only a file on Chief's own releases, never a link from anywhere else. */
function installer(rel: any, version: string): string | undefined {
  const assets: any[] = Array.isArray(rel?.assets) ? rel.assets : [];
  const at = (name: string) => assets.find((a) => a?.name === name)?.browser_download_url;
  const link = at(`Chief-${version}.dmg`) ?? at('Chief.dmg');
  if (typeof link !== 'string') return undefined;
  try {
    // Read as a browser would (so "../" can't climb out of the releases), then check where it lands.
    const u = new URL(link);
    return u.href.startsWith(`${RELEASES}download/`) && u.href === link ? link : undefined;
  } catch {
    return undefined;
  }
}

/** The notice for this version was closed: show it again only for a later one. */
export function dismissUpdate(version: unknown) {
  if (typeof version !== 'string' || version !== state.update.latest) return;
  state.update.dismissed = version;
  changed();
}

/** The downloaded app checks a minute after starting, then once a day. Built from source, you
 *  update with git, so only "Check now" asks. */
export function startUpdateChecks() {
  state.update.current = currentVersion();
  const downloaded = process.env.CHIEF_MAC_APP === '1' && process.env.NODE_ENV === 'production';
  if ((!downloaded || MOCK) && !process.env.CHIEF_UPDATE_URL) return;
  const tick = () => {
    if (state.settings.checkUpdates !== false) checkForUpdate();
  };
  setTimeout(tick, 60_000).unref?.();
  setInterval(tick, DAY).unref?.();
}
