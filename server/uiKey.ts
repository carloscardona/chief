// Who may use Chief's API. Being on this Mac isn't enough: a script an agent runs (an npm script,
// a test) is on this Mac too, and could otherwise list pending approvals and approve its own.
//
// - This Mac: a key made fresh at every launch. The Mac app makes it and hands it to the server on
//   its input (never in arguments, the environment or a file, which other programs can read); a
//   server started by hand makes its own and prints a link with it. The page gets it once, as a
//   cookie only the browser holds, and the Mac app's own calls send it as a header.
// - Phones and other devices (through Tailscale): the headers they arrive with can be faked by a
//   program on this Mac, so each device is also paired once with a code shown on the Mac. The
//   device keeps a long-lived cookie; Chief keeps only its hash.
import crypto from 'node:crypto';
import type express from 'express';
import type { Device } from '../shared/types.ts';

export const KEY_COOKIE = 'chief_key';
export const DEVICE_COOKIE = 'chief_device';
export const KEY_HEADER = 'x-chief-key';
/** API routes open without a key: whether Chief is busy (counts only), and pairing a device. */
export const OPEN_ROUTES = new Set(['/api/idle', '/api/pair']);

let key = '';
export const newKey = () => crypto.randomBytes(32).toString('base64url');
export const setUiKey = (k: string) => void (key = k);
export const uiKey = () => key;

const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
function same(a: string, b: string) {
  const x = Buffer.from(hash(a));
  const y = Buffer.from(hash(b));
  return crypto.timingSafeEqual(x, y);
}

export function cookie(req: express.Request, name: string): string {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

/** A request from this Mac carries this launch's key, as the page's cookie or the app's header. */
export function hasKey(req: express.Request): boolean {
  if (!key) return false;
  const given = String(req.headers[KEY_HEADER] ?? '') || cookie(req, KEY_COOKIE);
  return !!given && same(given, key);
}

/** A device's request carries the key it was given when it was paired. */
export function deviceHasKey(req: express.Request, device: Device | undefined): boolean {
  const given = cookie(req, DEVICE_COOKIE);
  return !!given && !!device?.keyHash && same(hash(given), device.keyHash);
}

/** Opening Chief with ?key=… (the Mac app, or the printed link) leaves the key as a cookie only
 *  this browser holds, and takes it out of the address. A wrong key is ignored. */
export function acceptKeyLink(req: express.Request, res: express.Response): boolean {
  const given = typeof req.query.key === 'string' ? req.query.key : '';
  if (req.method !== 'GET' || !given) return false;
  const url = new URL(req.originalUrl, 'http://x');
  url.searchParams.delete('key');
  if (key && same(given, key)) res.setHeader('Set-Cookie', `${KEY_COOKIE}=${encodeURIComponent(key)}; Path=/; HttpOnly; SameSite=Strict`);
  res.redirect(302, url.pathname + url.search);
  return true;
}

/** Whether the request is for `prefix` ("/api/", "/mcp/"…), in any case. Express matches routes
 *  without regard to case, so "/API/approvals/1" reaches the same handler as "/api/approvals/1":
 *  every check on a path's prefix has to ignore case too. */
export const under = (req: express.Request, prefix: string) => req.path.toLowerCase().startsWith(prefix);

/** Chief's check on every request, after the host and device checks: true when it answered the
 *  request itself (a key link, or turned away for want of a key). */
export function keyGate(req: express.Request, res: express.Response, remote: boolean, device?: Device): boolean {
  if (!remote && acceptKeyLink(req, res)) return true;
  if (!under(req, '/api/') || OPEN_ROUTES.has(req.path)) return false;
  if (remote ? deviceHasKey(req, device) : hasKey(req)) return false;
  res.status(401).json({ error: 'locked', pair: remote });
  return true;
}

// ---- pairing a device: a short code shown on the Mac, typed on the device

const PAIR_MINUTES = 10;
const PAIR_TRIES = 5;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const codes = new Map<string, { code: string; until: number; tries: number }>();

/** A fresh code for a device, valid for 10 minutes. Kept in memory only. */
export function startPairing(deviceId: string, now = Date.now()): string {
  let code = '';
  for (const b of crypto.randomBytes(8)) code += ALPHABET[b % ALPHABET.length];
  code = `${code.slice(0, 4)}-${code.slice(4)}`;
  codes.set(deviceId, { code, until: now + PAIR_MINUTES * 60_000, tries: 0 });
  return code;
}

/** The codes waiting to be typed, for the Mac's Settings (never saved to disk). */
export function pairCodes(now = Date.now()): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, c] of codes) if (c.until > now) out[id] = c.code;
  return out;
}

export const cancelPairing = (deviceId: string) => void codes.delete(deviceId);

/** The device typed a code. Right: it gets a key (to keep as a cookie) and the device its hash.
 *  Wrong five times, or too late: the code is dropped and a new one is needed. */
export function pair(device: Device, typed: string, now = Date.now()): string {
  const c = codes.get(device.id);
  if (!c || c.until <= now) {
    codes.delete(device.id);
    throw new Error('No pairing code is waiting for this device. On your Mac, open Settings › Phone › Devices and press Pair.');
  }
  const clean = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!same(clean(typed), clean(c.code))) {
    if (++c.tries >= PAIR_TRIES) {
      codes.delete(device.id);
      throw new Error('Too many wrong codes. Make a new one on your Mac.');
    }
    throw new Error('That code isn’t right. Check it on your Mac and try again.');
  }
  codes.delete(device.id);
  const deviceKey = newKey();
  device.keyHash = hash(deviceKey);
  return deviceKey;
}

export const deviceCookie = (deviceKey: string) => `${DEVICE_COOKIE}=${encodeURIComponent(deviceKey)}; Path=/; Max-Age=${365 * 24 * 3600}; HttpOnly; Secure; SameSite=Strict`;

/** The Mac app writes the key as the first line of the server's input. */
export function readKeyFromInput(input: NodeJS.ReadableStream, ms = 3000): Promise<string> {
  return new Promise((resolve) => {
    let buf = '';
    const done = (k: string) => {
      clearTimeout(timer);
      input.removeListener('data', onData);
      (input as any).pause?.();
      resolve(k);
    };
    const onData = (d: Buffer | string) => {
      buf += String(d);
      const i = buf.indexOf('\n');
      if (i >= 0) done(buf.slice(0, i).trim());
    };
    const timer = setTimeout(() => done(''), ms);
    input.on('data', onData);
  });
}
