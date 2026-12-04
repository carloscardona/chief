// An agent's own pages in the browser (browser.ts). The browser never opens this Mac or the local
// network, so a page an agent built in its project couldn't be looked at. Instead Chief serves that
// one project folder, read-only, at a private address made for that agent, and only that agent's
// browser may open it: the agent asks for "project:/index.html" and Chief turns it into the address.
//   - Only files inside the project folder, after following links; no hidden files or folders
//     (.git, .env, .browser), and no key or password files (policy.ts › isSecretPath).
//   - Only GET and HEAD, no folder listings.
//   - Every page is sent with a content policy that lets it load and send only to itself and https
//     sites. So a page the agent wrote can't reach Chief's window or other programs on this Mac
//     (they're all plain http), even in the user's own Chrome where Chief's network filter doesn't
//     apply; addresses are also checked after every step, as for any page.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { isSecretPath } from './policy.ts';

export const PROJECT_SCHEME = 'project:';

/** What a served page may load and send to: itself and https sites, nothing on plain http. */
export const PAGE_POLICY = [
  "default-src 'self' https: data: blob: 'unsafe-inline' 'unsafe-eval'",
  "connect-src 'self' https: wss:",
  "form-action 'self' https:",
  "frame-src 'self' https:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
};

const inside = (p: string, root: string) => p === root || p.startsWith(root + path.sep);

/** The file to serve for a request path, or null when it isn't one the agent's page may have. */
export function fileFor(root: string, urlPath: string): string | null {
  let rel: string;
  try {
    rel = decodeURIComponent(urlPath.split(/[?#]/)[0]);
  } catch {
    return null;
  }
  if (rel.includes('\0') || rel.includes('\\')) return null;
  const parts = rel.split('/').filter(Boolean);
  if (parts.some((p) => p.startsWith('.'))) return null;
  let real: string;
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(root);
    real = fs.realpathSync(path.join(realRoot, ...parts));
    if (fs.statSync(real).isDirectory()) real = fs.realpathSync(path.join(real, 'index.html'));
  } catch {
    return null;
  }
  // A link out of the folder, or to a hidden file inside it, doesn't count as the folder's.
  if (!inside(real, realRoot)) return null;
  if (
    path
      .relative(realRoot, real)
      .split(path.sep)
      .some((p) => p.startsWith('.'))
  )
    return null;
  if (isSecretPath(real, realRoot) || !fs.statSync(real).isFile()) return null;
  return real;
}

const plain = (res: http.ServerResponse, code: number, text: string) =>
  void res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'content-security-policy': PAGE_POLICY, 'x-content-type-options': 'nosniff' }).end(text);

/** Serve one folder, read-only, on this Mac only. */
export function servePreview(root: string): Promise<{ origin: string; port: number; close: () => void }> {
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return plain(res, 405, 'Only reading pages is allowed here.');
    const file = fileFor(root, req.url ?? '/');
    if (!file) return plain(res, 404, 'Not found in the project folder.');
    const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, {
      'content-type': type,
      'content-length': fs.statSync(file).size,
      'content-security-policy': PAGE_POLICY,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
    });
    if (req.method === 'HEAD') return void res.end();
    fs.createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      resolve({ origin: `http://127.0.0.1:${port}`, port, close: () => server.close() });
    });
  });
}

const previews = new Map<string, Promise<{ origin: string; port: number; close: () => void }>>();
const ports = new Map<string, number>();

/** The agent's own address for its project folder, started the first time it's asked for. */
export async function previewOrigin(agentId: string, root: string): Promise<string> {
  let p = previews.get(agentId);
  if (!p) {
    p = servePreview(root);
    previews.set(agentId, p);
    p.then(
      (s) => ports.set(agentId, s.port),
      () => previews.delete(agentId),
    );
  }
  return (await p).origin;
}

/** The port of the agent's own pages, if they're being served. */
export const previewPort = (agentId: string): number | undefined => ports.get(agentId);

/** Whether an address is the agent's own pages. */
export function isOwnPage(agentId: string, raw: string): boolean {
  const port = ports.get(agentId);
  if (!port) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' && u.hostname === '127.0.0.1' && Number(u.port) === port;
  } catch {
    return false;
  }
}

/** "project:/site/index.html" (or "project:index.html") as the agent's own address; null for any other address. */
export async function projectAddress(agentId: string, root: string, raw: string): Promise<string | null> {
  if (!raw.toLowerCase().startsWith(PROJECT_SCHEME)) return null;
  const rest = raw.slice(PROJECT_SCHEME.length).replace(/^\/*/, '/');
  return (await previewOrigin(agentId, root)) + rest;
}

/** The turn ended: stop serving the agent's pages. */
export function stopPreview(agentId: string) {
  const p = previews.get(agentId);
  previews.delete(agentId);
  ports.delete(agentId);
  void p?.then((s) => s.close()).catch(() => {});
}
