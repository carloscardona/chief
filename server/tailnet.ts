// Reaching Chief from your other devices through Tailscale. `tailscale serve` proxies
// https://<this-mac>.<tailnet>.ts.net to Chief on 127.0.0.1, and tells Chief who is asking
// (Tailscale-User-Login). Chief only answers its owner: the account this Mac is signed in with.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import type { RemoteInfo } from '../shared/types.ts';

// The app's own CLI first: it always matches the running Tailscale service.
const CANDIDATES = ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', 'tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale'];
let bin = '';

function run(args: string[], timeout = 8000): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    if (!bin) return resolve({ ok: false, out: '', err: 'Tailscale is not installed' });
    execFile(bin, args, { timeout }, (e, out, err) => resolve({ ok: !e, out: String(out), err: String(err || e?.message || '') }));
  });
}

async function findBin() {
  for (const c of CANDIDATES) {
    if (c.includes('/') && !fs.existsSync(c)) continue;
    bin = c;
    if ((await run(['version'], 4000)).ok) return;
  }
  bin = '';
}

let owner = '';
export const tailnet: RemoteInfo = { installed: false, running: false, host: '', https: false, serving: false, url: '', detail: 'checking…' };

export async function refreshTailnet(port: number): Promise<RemoteInfo> {
  if (!bin) await findBin();
  const next: RemoteInfo = { installed: !!bin, running: false, host: '', https: false, serving: false, url: '', detail: '' };
  if (!bin) {
    next.detail = 'Tailscale is not installed on this Mac.';
    return Object.assign(tailnet, next);
  }
  const st = await run(['status', '--json']);
  let s: any = {};
  try {
    s = JSON.parse(st.out);
  } catch {
    /* not running */
  }
  if (s.BackendState !== 'Running' || !s.Self) {
    next.detail = 'Tailscale is not connected on this Mac.';
    owner = '';
    return Object.assign(tailnet, next);
  }
  next.running = true;
  next.host = String(s.Self.DNSName ?? '').replace(/\.$/, '');
  owner = s.Self.Tags?.length ? '' : (s.User?.[String(s.Self.UserID)]?.LoginName ?? '');
  next.https = Array.isArray(s.CertDomains) && s.CertDomains.length > 0;
  next.url = `https://${next.host}`;

  const sv = await run(['serve', 'status', '--json']);
  try {
    const handlers = JSON.parse(sv.out || '{}')?.Web?.[`${next.host}:443`]?.Handlers ?? {};
    next.serving = String(handlers['/']?.Proxy ?? '').replace(/\/$/, '').endsWith(`:${port}`);
  } catch {
    next.serving = false;
  }
  next.detail = !owner
    ? 'This Mac is a tagged Tailscale device, so Chief cannot tell who owns it. Phone access is off.'
    : !next.https
      ? 'Turn on HTTPS for your tailnet (Tailscale admin console › DNS › HTTPS Certificates).'
      : next.serving
        ? `Open ${next.url} on your phone.`
        : 'Ready to turn on.';
  return Object.assign(tailnet, next);
}

/** True when a request came through `tailscale serve` from the owner's own account. */
export function fromOwner(headers: Record<string, string | string[] | undefined>) {
  const login = headers['tailscale-user-login'];
  return !!owner && typeof login === 'string' && login.toLowerCase() === owner.toLowerCase();
}

/** Start or stop serving Chief on this Mac's tailnet address. The setting survives restarts. */
export async function setServing(on: boolean, port: number) {
  if (!tailnet.running) throw new Error(tailnet.detail || 'Tailscale is not connected.');
  if (on && !tailnet.https) throw new Error('Turn on HTTPS for your tailnet first: Tailscale admin console › DNS › HTTPS Certificates.');
  if (on && !owner) throw new Error(tailnet.detail);
  const r = on ? await run(['serve', '--bg', '--https=443', `http://127.0.0.1:${port}`], 30_000) : await run(['serve', '--https=443', 'off'], 15_000);
  if (!r.ok) throw new Error((r.err || r.out).trim() || 'tailscale serve failed');
  return refreshTailnet(port);
}
