// The bot webhook: when work a bot asked for is finished, Chief POSTs the result to one address
// Carlos set in Settings (a bot's "job finished" routine). Nothing else ever goes there.
import fs from 'node:fs';
import path from 'node:path';
import type { BotMessage } from '../shared/types.ts';
import { HOME, changed, state } from './store.ts';

const FILE = path.join(HOME, 'bot-webhook.json');
const TIMEOUT_MS = 10_000;
/** Waits before the 2nd, 3rd and 4th tries. CHIEF_WEBHOOK_RETRY_MS="1000,2000,3000" for tests. */
const RETRY_MS = (process.env.CHIEF_WEBHOOK_RETRY_MS ?? '30000,120000,600000').split(',').map(Number);
const PER_MINUTE = 20;

interface Config {
  url: string;
  key: string;
  keyHeader: string;
}

function read(): Config | null {
  try {
    const c = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return c?.url ? c : null;
  } catch {
    return null;
  }
}
let config = read();
const publish = () => {
  state.botWebhook = config ? { configured: true, host: new URL(config.url).host, keyHeader: config.keyHeader || undefined, hasKey: !!config.key } : { configured: false };
};
publish();

/** https anywhere; plain http only to this Mac or the tailnet, so a reply never crosses the internet unencrypted. */
function checkUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error('That isn’t a web address. It should start with https://');
  }
  if (u.protocol === 'https:') return u;
  const h = u.hostname;
  const tailnet = /\.ts\.net$/i.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(h);
  if (u.protocol === 'http:' && (h === 'localhost' || h === '127.0.0.1' || tailnet)) return u;
  throw new Error('The webhook address must use https:// (plain http:// only works for this Mac or your tailnet).');
}

export function saveWebhook(b: { url?: unknown; key?: unknown; keyHeader?: unknown }) {
  // Leaving the address empty keeps the one already saved (to change just the key).
  const url = typeof b.url === 'string' && b.url.trim() ? checkUrl(b.url).toString() : config?.url ?? checkUrl('').toString();
  const keyHeader = String(b.keyHeader ?? '').trim();
  if (keyHeader && !/^[A-Za-z0-9-]{1,64}$/.test(keyHeader)) throw new Error('The key header should be a header name like Authorization or X-Api-Key.');
  // Leaving the key empty keeps the one already saved.
  const key = typeof b.key === 'string' && b.key.trim() ? b.key.trim() : config?.key ?? '';
  if (/[\r\n]/.test(key)) throw new Error('The key can’t contain line breaks.');
  config = { url, key, keyHeader: keyHeader || (key ? 'Authorization' : '') };
  fs.writeFileSync(FILE, JSON.stringify(config), { mode: 0o600 });
  fs.chmodSync(FILE, 0o600);
  publish();
  changed();
}

export function removeWebhook() {
  config = null;
  fs.rmSync(FILE, { force: true });
  publish();
  changed();
}

const sent: number[] = [];
function overLimit() {
  const now = Date.now();
  while (sent.length && now - sent[0] > 60_000) sent.shift();
  return sent.length >= PER_MINUTE;
}

/** One POST. ok, or whether trying again could help. */
async function post(body: unknown): Promise<{ ok: boolean; retry: boolean; status?: number; error?: string }> {
  if (!config) return { ok: false, retry: false, error: 'No webhook set' };
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'User-Agent': 'Chief' };
  if (config.key && config.keyHeader) headers[config.keyHeader] = config.key;
  sent.push(Date.now());
  const host = new URL(config.url).host;
  try {
    // No redirects: the result goes to the address Carlos set and nowhere else.
    const res = await fetch(config.url, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    console.log(`[chief] webhook → ${host}: HTTP ${res.status}`);
    if (res.status >= 200 && res.status < 300) return { ok: true, retry: false, status: res.status };
    return { ok: false, retry: res.status >= 500, status: res.status, error: `HTTP ${res.status}` };
  } catch (e: any) {
    const error = e?.name === 'TimeoutError' ? `No answer in ${TIMEOUT_MS / 1000} s` : String(e?.cause?.code ?? e?.message ?? e);
    console.log(`[chief] webhook → ${host}: ${error}`);
    return { ok: false, retry: true, error };
  }
}

/** Settings › Send test. */
export async function testWebhook() {
  const r = await post({ status: 'test' });
  if (!r.ok) throw new Error(`The test didn’t go through: ${r.error}.`);
  return { status: r.status };
}

/** A bot request is finished: queue its result for the webhook (if one is set). */
export function queueDelivery(m: BotMessage) {
  m.webhook = config ? { status: 'pending', attempts: 0, nextAt: Date.now() } : { status: 'off', attempts: 0 };
  changed();
}

let busy = false;
/** Send what's due. Runs on a timer, so deliveries queued before a restart go out after it. */
export async function deliverDue(payload: (m: BotMessage) => unknown) {
  if (busy) return;
  busy = true;
  try {
    for (const m of state.botMessages) {
      const w = m.webhook;
      if (w?.status !== 'pending' || (w.nextAt ?? 0) > Date.now()) continue;
      if (!config) {
        m.webhook = { ...w, status: 'off', nextAt: undefined };
        changed();
        continue;
      }
      if (overLimit()) break;
      const r = await post(payload(m));
      w.attempts++;
      if (r.ok) Object.assign(w, { status: 'sent', nextAt: undefined, lastError: undefined, sentAt: Date.now() });
      else if (r.retry && w.attempts <= RETRY_MS.length) Object.assign(w, { lastError: r.error, nextAt: Date.now() + RETRY_MS[w.attempts - 1] });
      else Object.assign(w, { status: 'failed', lastError: r.error, nextAt: undefined });
      changed();
    }
  } finally {
    busy = false;
  }
}
