// The fresh browser's only way out (browser.ts): Chrome is started with this proxy, so every request
// it makes (pages, images, scripts, fetch, WebSockets, redirects) goes through Chief. The proxy looks
// each name up itself, refuses any that point to this Mac or the local network, and connects to the
// very address it checked, so a name that changes its answer between lookups (DNS rebinding) can't
// slip through. Checking where tabs ended up afterwards (browser.ts › fenceTabs) is too late: the
// request has been sent by then. Anything it can't read or check is refused.
import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import { isPrivate } from './web.ts';

export const REFUSED = 'Chief stops the browser from reaching this Mac or the local network.';

/** Whether an address may not be reached. Tests pass their own. */
export type Blocked = (ip: string, port: number) => boolean;

/** The one address to connect to for host:port, or null when it's refused. Every address the name
 *  has is checked, like the address check before navigating (browser.ts › addressProblem). */
export async function resolveAllowed(host: string, port: number, blocked: Blocked): Promise<string | null> {
  const h = host.replace(/^\[|\]$/g, '');
  if (!h || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (net.isIP(h)) return blocked(h, port) ? null : h;
  try {
    const all = await dns.lookup(h, { all: true });
    if (!all.length || all.some((a) => blocked(a.address, port))) return null;
    return all[0].address;
  } catch {
    return null;
  }
}

/** Start a proxy on this Mac; `url` is what Chrome is given. */
export function startProxy(blocked: Blocked = (ip) => isPrivate(ip)): Promise<{ url: string; close: () => void }> {
  const server = http.createServer(async (req, res) => {
    // A plain http request comes with the whole address: http://host:port/path.
    let u: URL;
    try {
      u = new URL(req.url ?? '');
      if (u.protocol !== 'http:') throw new Error();
    } catch {
      return void res.writeHead(400, { 'content-type': 'text/plain' }).end('Only web addresses go through Chief.');
    }
    const port = Number(u.port || 80);
    const ip = await resolveAllowed(u.hostname, port, blocked);
    if (!ip) return void res.writeHead(403, { 'content-type': 'text/plain' }).end(REFUSED);
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    const out = http.request({ host: ip, port, method: req.method, path: u.pathname + u.search, headers }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    });
    out.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    req.pipe(out);
  });
  // https and WebSockets: a tunnel to host:port, opened only to the checked address.
  server.on('connect', async (req, client: net.Socket, head: Buffer) => {
    client.on('error', () => {});
    let host = '';
    let port = 0;
    try {
      const u = new URL(`http://${req.url}`);
      host = u.hostname;
      port = Number(u.port || 443);
    } catch {
      /* refused below */
    }
    const ip = host ? await resolveAllowed(host, port, blocked) : null;
    if (!ip) return void client.end('HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\n\r\n' + REFUSED);
    const up = net.connect(port, ip, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(client);
      client.pipe(up);
    });
    up.on('error', () => client.destroy());
    client.on('close', () => up.destroy());
  });
  // Anything else (an upgrade without a tunnel) has no handler, so Node closes it.
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      resolve({ url: `http://127.0.0.1:${port}`, close: () => server.close() });
    });
  });
}
