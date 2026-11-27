// Run with: npx tsx server/uiKey.test.ts
// Who may use Chief's API (uiKey.ts): this launch's key on this Mac, a paired key on a device.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import express from 'express';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-uikey-test-'));
process.env.CHIEF_HOME = home;
process.env.CHIEF_MOCK = '1';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const { state, changed, flush } = await import('./store.ts');
const k = await import('./uiKey.ts');
import type { Device } from '../shared/types.ts';

// A small server with Chief's gate in front, like index.ts. "x-test-remote" stands in for a request
// that came through Tailscale from the device named in it.
const phone: Device = { id: 'd_phone', name: 'Alex’s phone', os: 'iOS', at: 0 };
let decided = 0;
const app = express();
app.use(express.json());
app.use((req, res, next) => {
  const remote = req.headers['x-test-remote'] != null;
  const device = remote ? [phone].find((d) => d.id === req.headers['x-test-remote']) : undefined;
  if (k.keyGate(req, res, remote, device)) return;
  next();
});
app.get('/api/state', (_req, res) => void res.json({ approvals: [{ id: 'ap_1', status: 'pending' }] }));
app.post('/api/approvals/:id', (_req, res) => void (decided++, res.json({ ok: true })));
// A router mounted under /api, like Chief's files and watch routes.
const sub = express.Router();
sub.get('/watch', (_req, res) => void (decided++, res.json({})));
app.use('/api', sub);
app.get('/api/idle', (_req, res) => void res.json({ running: 0 }));
app.get('/', (_req, res) => void res.send('page'));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
const call = (p: string, init: RequestInit = {}) => fetch(base + p, { redirect: 'manual', ...init });
const approve = (headers: Record<string, string> = {}) =>
  call('/api/approvals/ap_1', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ decision: 'approve' }) });

const key = k.newKey();
k.setUiKey(key);

// ---- this Mac
t('without the key, approvals can’t be listed', (await call('/api/state')).status === 401);
t('…or decided (a script an agent runs is on this Mac too)', (await approve()).status === 401 && decided === 0);
t('a wrong key is refused', (await approve({ 'x-chief-key': k.newKey() })).status === 401 && decided === 0);
t('with the key (the Mac app’s header), approvals can be listed', (await call('/api/state', { headers: { 'x-chief-key': key } })).status === 200);
t('…and decided', (await approve({ 'x-chief-key': key })).status === 200 && decided === 1);
t('the page’s cookie works the same', (await approve({ cookie: `${k.KEY_COOKIE}=${key}` })).status === 200 && decided === 2);
// Express matches routes without regard to case, so the gate must too. (This test server keeps
// Express's default; Chief also turns on case-sensitive routing.)
for (const p of ['/API/approvals/ap_1', '/Api/approvals/ap_1', '/aPI/approvals/ap_1']) {
  const before = decided;
  const res = await call(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  t(`${p} without the key never reaches the handler`, (res.status === 401 || res.status === 404) && decided === before, res.status);
}
for (const p of ['/%61pi/approvals/ap_1', '/%41PI/approvals/ap_1']) {
  const before = decided;
  const res = await call(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  t(`${p} (percent-encoded) never reaches the handler`, (res.status === 401 || res.status === 404) && decided === before, res.status);
}
{
  const before = decided;
  const res = await call('/API/watch');
  t('a router mounted under /api is locked in any case too', res.status === 401 && decided === before, res.status);
}
t('/API/idle isn’t one of the open routes', (await call('/API/idle')).status === 401);
const idle = await call('/api/idle');
t('whether Chief is busy is open without a key (for restart scripts)', idle.status === 200);
t('the page itself loads without a key (it shows how to get in)', (await call('/')).status === 200);

const link = await call(`/?key=${encodeURIComponent(key)}&approvals`);
const set = link.headers.get('set-cookie') ?? '';
t('opening the key link leaves the key as a cookie only the browser can see', new RegExp(`^${k.KEY_COOKIE}=`).test(set) && /HttpOnly/.test(set) && /SameSite=Strict/.test(set), set);
t('…and takes it out of the address', link.status === 302 && /^\/\?approvals=?$/.test(link.headers.get('location') ?? ''), link.headers.get('location'));
const bad = await call(`/?key=nope`);
t('a wrong key link sets nothing', bad.status === 302 && !bad.headers.get('set-cookie'));

k.setUiKey(k.newKey());
t('after a restart (a new key), the old one stops working', (await approve({ 'x-chief-key': key })).status === 401);
k.setUiKey(key);

// ---- a device through Tailscale
const remote = { 'x-test-remote': phone.id };
const locked = await call('/api/state', { headers: remote });
t('a device that isn’t paired is turned away, and told it can pair', locked.status === 401 && (await locked.json()).pair === true);
t('the Mac’s key doesn’t open it for a device (its headers could be faked)', (await call('/api/state', { headers: { ...remote, 'x-chief-key': key } })).status === 401);
let code = k.startPairing(phone.id);
t('a pairing code is short enough to type', /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code), code);
t('…and is shown on the Mac', k.pairCodes()[phone.id] === code);
const fails_ = (f: () => unknown) => {
  try {
    f();
    return '';
  } catch (e: any) {
    return String(e.message);
  }
};
t('a wrong code is refused', /isn’t right/.test(fails_(() => k.pair(phone, 'AAAA-AAAA'))) && !phone.keyHash);
const devKey = k.pair(phone, code.toLowerCase().replace('-', ' '));
t('the right code (any case or spacing) gives the device a key, and Chief keeps only its hash', !!devKey && !!phone.keyHash && phone.keyHash !== devKey);
t('the code is used up', !k.pairCodes()[phone.id] && /No pairing code/.test(fails_(() => k.pair(phone, code))));
t('the device’s cookie opens Chief for it', (await call('/api/state', { headers: { ...remote, cookie: `${k.DEVICE_COOKIE}=${devKey}` } })).status === 200);
t('…but not for this Mac', (await call('/api/state', { headers: { cookie: `${k.DEVICE_COOKIE}=${devKey}` } })).status === 401);
t('its cookie lasts, and only over HTTPS', /Max-Age=\d{7,}/.test(k.deviceCookie(devKey)) && /Secure/.test(k.deviceCookie(devKey)));

code = k.startPairing(phone.id);
for (let i = 0; i < 4; i++) fails_(() => k.pair(phone, 'ZZZZ-ZZZZ'));
t('five wrong codes drop the code', /Too many/.test(fails_(() => k.pair(phone, 'ZZZZ-ZZZZ'))) && /No pairing code/.test(fails_(() => k.pair(phone, code))));
k.startPairing(phone.id, Date.now() - 11 * 60_000);
t('a code older than 10 minutes is gone', !k.pairCodes()[phone.id]);

// ---- codes and keys never reach the disk
state.pairCodes = { [phone.id]: k.startPairing(phone.id) };
changed();
flush();
const saved = fs.readFileSync(path.join(home, 'state.json'), 'utf8');
t('pairing codes aren’t saved', !saved.includes('pairCodes') && !saved.includes(state.pairCodes[phone.id]));
t('the launch key isn’t saved', !saved.includes(key));

// ---- the Mac app hands the key over on the server's input
const input = new PassThrough();
const got = k.readKeyFromInput(input, 1000);
input.write('abc');
input.write('123\nmore');
t('the key is read from the first line of input', (await got) === 'abc123');
t('no key on the input in time: none', (await k.readKeyFromInput(new PassThrough(), 50)) === '');

server.close();
fs.rmSync(home, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
