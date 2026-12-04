// The bot webhook: when work a bot asked for is finished, Chief POSTs the result to one address
// the user set in Settings (a bot's "job finished" routine). If the user turns them on, Chief's
// notifications go there too (botNotify.ts). Nothing else ever goes there.
import fs from 'node:fs';
import path from 'node:path';
import type { BotMessage } from '../shared/types.ts';
import { HOME, changed, state } from './store.ts';
import { forget, hide, isPlain, reveal } from './secrets.ts';

const FILE = path.join(HOME, 'bot-webhook.json');
const TIMEOUT_MS = 10_000;
/** Waits before the 2nd, 3rd and 4th tries. CHIEF_WEBHOOK_RETRY_MS="1000,2000,3000" for tests. */
export const RETRY_MS = (process.env.CHIEF_WEBHOOK_RETRY_MS ?? '30000,120000,600000').split(',').map(Number);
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
/** The key is in the Keychain; the file holds only its name. */
function write() {
  if (!config) return;
  fs.writeFileSync(FILE, JSON.stringify({ ...config, key: hide('webhook.key', config.key) ?? '' }), { mode: 0o600 });
  fs.chmodSync(FILE, 0o600);
}
let config = read();
if (config) {
  const plain = isPlain(config.key);
  config.key = reveal('webhook.key', config.key) ?? '';
  if (plain) write();
}
const publish = () => {
  state.botWebhook = config ? { configured: true, host: new URL(config.url).host, keyHeader: config.keyHeader || undefined, hasKey: !!config.key } : { configured: false };
};
publish();

/** https anywhere; plain http only to this Mac or the tailnet, so a reply never crosses the internet unencrypted. */
export function checkUrl(raw: string): URL {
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
  const url = typeof b.url === 'string' && b.url.trim() ? checkUrl(b.url).toString() : (config?.url ?? checkUrl('').toString());
  const keyHeader = String(b.keyHeader ?? '').trim();
  if (keyHeader && !/^[A-Za-z0-9-]{1,64}$/.test(keyHeader)) throw new Error('The key header should be a header name like Authorization or X-Api-Key.');
  // Leaving the key empty keeps the one already saved.
  const key = typeof b.key === 'string' && b.key.trim() ? b.key.trim() : (config?.key ?? '');
  if (/[\r\n]/.test(key)) throw new Error('The key can’t contain line breaks.');
  config = { url, key, keyHeader: keyHeader || (key ? 'Authorization' : '') };
  if (!key) forget('webhook.key');
  write();
  publish();
  changed();
}

export function removeWebhook() {
  config = null;
  forget('webhook.key');
  fs.rmSync(FILE, { force: true });
  publish();
  changed();
}

export type PostResult = { ok: boolean; retry: boolean; status?: number; error?: string };

/** One JSON POST to an address the user set: no redirects, a 10 s limit, and only host and status logged.
 *  ok, or whether trying again could help (network trouble or a 5xx; a 4xx won't get better). */
export async function postJson(url: string, headers: Record<string, string>, body: unknown, label: string): Promise<PostResult> {
  const host = new URL(url).host;
  try {
    // No redirects: it goes to the address the user set and nowhere else.
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Chief', ...headers },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    console.log(`[chief] ${label} → ${host}: HTTP ${res.status}`);
    if (res.status >= 200 && res.status < 300) return { ok: true, retry: false, status: res.status };
    return { ok: false, retry: res.status >= 500, status: res.status, error: `HTTP ${res.status}` };
  } catch (e: any) {
    const error = e?.name === 'TimeoutError' ? `No answer in ${TIMEOUT_MS / 1000} s` : String(e?.cause?.code ?? e?.message ?? e);
    console.log(`[chief] ${label} → ${host}: ${error}`);
    return { ok: false, retry: true, error };
  }
}

/** A per-minute cap, so a loop can never flood a receiver. */
export function rateLimiter(perMinute: number) {
  const sent: number[] = [];
  return {
    over() {
      const now = Date.now();
      while (sent.length && now - sent[0] > 60_000) sent.shift();
      return sent.length >= perMinute;
    },
    hit: () => sent.push(Date.now()),
  };
}

const limiter = rateLimiter(PER_MINUTE);
const overLimit = () => limiter.over();

/** Whether a webhook is set. */
export const webhookSet = () => !!config;

/** One POST to the webhook now, counted against the per-minute cap. */
export async function post(body: unknown): Promise<PostResult> {
  if (!config) return { ok: false, retry: false, error: 'No webhook set' };
  const headers: Record<string, string> = {};
  if (config.key && config.keyHeader) headers[config.keyHeader] = config.key;
  limiter.hit();
  return postJson(config.url, headers, body, 'webhook');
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

export type Delivery = NonNullable<BotMessage['webhook']>;

let busy = false;
/** Send what's due: finished bot work and notifications, each with its own delivery record.
 *  Runs on a timer, so deliveries queued before a restart go out after it. */
export async function deliverDue(items: { webhook?: Delivery; body: () => unknown }[]) {
  if (busy) return;
  busy = true;
  try {
    for (const { webhook: w, body } of items) {
      if (w?.status !== 'pending' || (w.nextAt ?? 0) > Date.now()) continue;
      if (!config) {
        Object.assign(w, { status: 'off', nextAt: undefined });
        changed();
        continue;
      }
      if (overLimit()) break;
      const r = await post(body());
      w.attempts++;
      w.code = r.status;
      if (r.ok) Object.assign(w, { status: 'sent', nextAt: undefined, lastError: undefined, sentAt: Date.now() });
      else if (r.retry && w.attempts <= RETRY_MS.length) Object.assign(w, { lastError: r.error, nextAt: Date.now() + RETRY_MS[w.attempts - 1] });
      else Object.assign(w, { status: 'failed', lastError: r.error, nextAt: undefined });
      changed();
    }
  } finally {
    busy = false;
  }
}
