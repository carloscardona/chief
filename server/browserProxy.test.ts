// Run with: npx tsx server/browserProxy.test.ts
// The fresh browser's proxy (browserProxy.ts): requests to this Mac or the local network are refused
// before they're sent, plain http and tunnels (https, WebSockets) alike; everything else goes through.
import http from 'node:http';
import net from 'node:net';
import { REFUSED, resolveAllowed, startProxy } from './browserProxy.ts';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

// A "website" and a "router on the home network", both really on this Mac.
const hits: string[] = [];
const serve = () =>
  new Promise<number>((resolve) => {
    const s = http.createServer((q, r) => {
      hits.push(`${(s.address() as net.AddressInfo).port}${q.url}`);
      r.end('hello');
    });
    s.listen(0, '127.0.0.1', () => resolve((s.address() as net.AddressInfo).port));
    servers.push(s);
  });
const servers: http.Server[] = [];
const site = await serve();
const router = await serve();

// In this test only the "website" counts as public.
const proxy = await startProxy((_ip, port) => port !== site);
const pp = Number(new URL(proxy.url).port);

const get = (url: string) =>
  new Promise<{ status: number; body: string }>((resolve) => {
    const r = http.request({ host: '127.0.0.1', port: pp, method: 'GET', path: url }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    r.on('error', () => resolve({ status: 0, body: '' }));
    r.end();
  });
const tunnel = (target: string) =>
  new Promise<string>((resolve) => {
    const s = net.connect(pp, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    let got = '';
    s.on('data', (d) => {
      got += d;
      if (got.includes('\r\n\r\n')) {
        if (got.startsWith('HTTP/1.1 200')) s.write('GET /through-tunnel HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
        else s.end();
      }
    });
    s.on('close', () => resolve(got));
    s.on('error', () => resolve(got));
  });

const ok = await get(`http://127.0.0.1:${site}/page`);
t('a public website loads through the proxy', ok.status === 200 && ok.body === 'hello', ok);
for (const host of ['127.0.0.1', 'localhost']) {
  const r = await get(`http://${host}:${router}/admin`);
  t(`a request to the local network (${host}) is refused before it's sent`, r.status === 403 && r.body === REFUSED && !hits.some((h) => h.startsWith(String(router))), r);
}
t('a tunnel (https, WebSockets) to a public site opens', /^HTTP\/1\.1 200/.test(await tunnel(`127.0.0.1:${site}`)) && hits.includes(`${site}/through-tunnel`));
const no = await tunnel(`localhost:${router}`);
t('a tunnel to the local network is refused', no.startsWith('HTTP/1.1 403') && !hits.some((h) => h.startsWith(String(router))), no.split('\r\n')[0]);
t('a tunnel to an address it can’t read is refused', (await tunnel('nonsense')).startsWith('HTTP/1.1 403'));
t('a request that isn’t a web address is refused', (await get('/not-absolute')).status === 400);
t('an ftp address is refused', (await get('ftp://example.com/')).status === 400);

// The real check: names and addresses on this Mac or the local network.
const realBlock = (await import('./web.ts')).isPrivate;
const real = (ip: string) => realBlock(ip);
t(
  'with the real check, 127.0.0.1, 10.x, 192.168.x, 169.254.x and ::1 are refused',
  (await Promise.all(['127.0.0.1', '10.0.0.1', '192.168.1.1', '169.254.169.254', '[::1]'].map((h) => resolveAllowed(h, 80, real)))).every((x) => x === null),
);
t('…and so is a name that points to this Mac', (await resolveAllowed('localhost', 80, real)) === null);
t('a public address is allowed as it is', (await resolveAllowed('93.184.215.14', 443, real)) === '93.184.215.14');
t('a name that doesn’t resolve is refused', (await resolveAllowed('nothing.invalid', 80, real)) === null);
t('a port outside 1–65535 is refused', (await resolveAllowed('93.184.215.14', 0, real)) === null && (await resolveAllowed('93.184.215.14', 70000, real)) === null);
// The proxy connects to the address it checked, not to the name (which could answer differently the next time).
t('a name comes back as the address that was checked, which is what the proxy connects to', net.isIP((await resolveAllowed('localhost', 80, () => false)) ?? '') > 0);

proxy.close();
for (const s of servers) s.close();
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
