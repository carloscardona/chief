// Web search for local agents. Claude Code's own WebSearch runs on Anthropic's servers, so a
// local model can't use it: Chief runs the search itself (DuckDuckGo, or Brave with the user's key)
// and hands back titles, links and snippets. The agent then reads pages with fetch_url.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, state } from './store.ts';
import { rateLimiter } from './webhook.ts';
import { forget, hide, isMissing, isPlain, reveal } from './secrets.ts';

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

const FILE = path.join(HOME, 'search.json');
const TIMEOUT_MS = 15_000;
const CACHE_MS = 10 * 60_000;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

// ---- the Brave key, kept out of state.json and never sent to the UI
function readKey(): string {
  try {
    const raw = String(JSON.parse(fs.readFileSync(FILE, 'utf8')).braveKey ?? '');
    const key = reveal('brave.key', raw) ?? '';
    if (isPlain(raw)) writeKey(key);
    return isMissing(key) ? '' : key;
  } catch {
    return '';
  }
}
/** The key is in the Keychain; the file holds only its name. */
function writeKey(k: string) {
  fs.writeFileSync(FILE, JSON.stringify({ braveKey: hide('brave.key', k) }), { mode: 0o600 });
  fs.chmodSync(FILE, 0o600);
}
export function saveBraveKey(key: string) {
  const k = key.trim();
  if (k && (k.length < 10 || k.length > 200 || /\s/.test(k))) throw new Error('That doesn’t look like a Brave Search API key.');
  if (k) writeKey(k);
  else {
    forget('brave.key');
    fs.rmSync(FILE, { force: true });
  }
  publishSearch();
}
export function publishSearch() {
  const k = readKey();
  state.search = { braveKey: k ? `ending …${k.slice(-4)}` : null };
}

// ---- parsing (pure, for tests)
const decode = (s: string) =>
  s
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();

/** DuckDuckGo's plain HTML results, without ads; redirect links unwrapped. */
export function parseDuckDuckGo(html: string): SearchResult[] {
  const out: SearchResult[] = [];
  const blocks = html.split(/<div class="result results_links/).slice(1);
  for (const b of blocks) {
    const a = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(b);
    if (!a) continue;
    let url = decode(a[1]);
    if (/duckduckgo\.com\/y\.js|ad_domain=|ad_provider=/.test(url)) continue; // an ad
    const wrapped = /duckduckgo\.com\/l\/\?(?:.*&)?uddg=([^&]+)/.exec(url);
    if (wrapped) url = decodeURIComponent(wrapped[1]);
    if (url.startsWith('//')) url = 'https:' + url;
    if (!/^https?:\/\//.test(url)) continue;
    const sn = /class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/.exec(b);
    out.push({ title: decode(a[2]), url, snippet: sn ? decode(sn[1]) : '' });
  }
  return out;
}

/** Brave Search API JSON. */
export function parseBrave(j: any): SearchResult[] {
  const list: any[] = Array.isArray(j?.web?.results) ? j.web.results : [];
  return list
    .filter((r) => typeof r?.url === 'string' && /^https?:\/\//.test(r.url))
    .map((r) => ({ title: decode(String(r.title ?? r.url)), url: r.url, snippet: decode(String(r.description ?? '')) }));
}

// ---- searching
const limiter = rateLimiter(12);
/** DuckDuckGo blocks an address that searches too fast; then Chief stops asking it for a while. */
const BLOCK_MS = 15 * 60_000;
const DDG_GAP_MS = Number(process.env.CHIEF_SEARCH_GAP_MS ?? 2500);
let ddgBlockedUntil = 0;
let ddgLast = 0;
export const searchBlockedUntil = () => (ddgBlockedUntil > Date.now() ? ddgBlockedUntil : 0);
/** For tests. */
export function resetSearch() {
  ddgBlockedUntil = 0;
  ddgLast = 0;
  cache.clear();
}
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const blockedMsg = () =>
  `Web search is unavailable until about ${clock(ddgBlockedUntil)} (DuckDuckGo is refusing searches from this Mac). Do not call search_web again in this task: finish with what you already found, and say in your report what you couldn’t look up. (A Brave key in Chief’s Settings › Models avoids this.)`;
const cache = new Map<string, { at: number; results: SearchResult[] }>();

/** Swappable in tests. */
export const net = { fetch: (url: string, init?: RequestInit) => fetch(url, init) };

async function duckDuckGo(query: string): Promise<SearchResult[]> {
  if (searchBlockedUntil()) throw new Error(blockedMsg());
  // Space searches out: a burst is what gets an address blocked.
  const wait = ddgLast + DDG_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  ddgLast = Date.now();
  const res = await net.fetch('https://html.duckduckgo.com/html/', {
    method: 'POST',
    headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.9' },
    body: new URLSearchParams({ q: query, kl: 'us-en' }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const html = await res.text();
  const results = parseDuckDuckGo(html);
  if (!results.length && (res.status !== 200 || /anomaly|captcha|challenge/i.test(html))) {
    ddgBlockedUntil = Date.now() + BLOCK_MS;
    console.log(`[chief] web search: DuckDuckGo refused a search (HTTP ${res.status}); pausing searches until ${clock(ddgBlockedUntil)}`);
    throw new Error(blockedMsg());
  }
  return results;
}

async function brave(query: string, count: number): Promise<SearchResult[]> {
  const key = readKey();
  if (!key) throw new Error('Brave search is chosen in Settings › Models, but no Brave API key is saved.');
  const res = await net.fetch(`https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({ q: query, count: String(count) })}`, {
    headers: { Accept: 'application/json', 'X-Subscription-Token': key },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 401 || res.status === 403) throw new Error('Brave refused the API key. Check it in Settings › Models.');
  if (res.status === 429) throw new Error('Brave’s search limit for this key is used up for now. Try again later.');
  if (!res.ok) throw new Error(`Brave search answered HTTP ${res.status}.`);
  return parseBrave(await res.json());
}

export async function searchWeb(query: string, count = 8): Promise<SearchResult[]> {
  const provider = state.settings.localSearch ?? 'duckduckgo';
  if (provider === 'off') throw new Error('Web search for local agents is switched off in Chief’s Settings › Models. Read pages you were given with fetch_url, or say what you couldn’t find.');
  const q = query.trim().replace(/\s+/g, ' ');
  if (!q) throw new Error('Give a search query.');
  if (q.length > 300) throw new Error('That query is too long; keep it under 300 characters.');
  const n = Math.max(1, Math.min(10, Math.floor(count) || 8));
  const key = `${provider}|${n}|${q.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.results;
  if (provider === 'duckduckgo' && searchBlockedUntil()) throw new Error(blockedMsg());
  if (limiter.over()) throw new Error('Too many searches in the last minute. Make fewer, better searches: read the results you already have with fetch_url, or finish with what you found.');
  limiter.hit();
  const results = (provider === 'brave' ? await brave(q, n) : await duckDuckGo(q)).slice(0, n);
  cache.set(key, { at: Date.now(), results });
  if (cache.size > 200) cache.delete(cache.keys().next().value!);
  return results;
}

/** What the search_web tool returns to the agent. */
export async function searchText(query: string, count?: number): Promise<string> {
  const results = await searchWeb(query, count);
  if (!results.length) return `No results for “${query}”. Try other words.`;
  const lines = results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet.length > 300 ? r.snippet.slice(0, 299) + '…' : r.snippet}` : ''}`);
  return `${lines.join('\n')}\n\nOpen a result with fetch_url to read it. Snippets can be out of date: check facts on the page itself.`;
}
