// Page fetching for agents that can't use Claude Code's own WebFetch (local models).
// It returns the page as plain text, a slice at a time, so it fits a small model's context.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';

const MAX_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 5;

/** Private, loopback and link-local addresses. Pages must not be able to steer an agent into
 *  Chief's own API on localhost or anything else on the home network. */
export function isPrivate(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  const v = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (mapped) return isPrivate(mapped[1]);
  return v === '::' || v === '::1' || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb') || v.startsWith('fc') || v.startsWith('fd');
}

/** Checks the address the connection actually uses, so DNS tricks can't slip past it. */
const guardedLookup: net.LookupFunction = (host, opts, cb) => {
  dns.lookup(host, { ...opts, all: true }, (err, addrs) => {
    if (err) return (cb as any)(err);
    const list = addrs as dns.LookupAddress[];
    const bad = list.find((a) => isPrivate(a.address));
    if (bad) return (cb as any)(new Error(`Refusing to fetch ${host}: it points to a private or local address (${bad.address}).`));
    if ((opts as any).all) return (cb as any)(null, list);
    return (cb as any)(null, list[0].address, list[0].family);
  });
};

interface Fetched {
  url: string;
  status: number;
  type: string;
  body: Buffer;
}

function get(url: URL, redirects = 0): Promise<Fetched> {
  return new Promise((resolve, reject) => {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return reject(new Error('Only http and https addresses can be fetched.'));
    if (net.isIP(url.hostname.replace(/^\[|\]$/g, '')) && isPrivate(url.hostname.replace(/^\[|\]$/g, ''))) return reject(new Error('Refusing to fetch a private or local address.'));
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(
      url,
      {
        method: 'GET',
        lookup: guardedLookup,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5',
          'Accept-Language': 'en-US,en;q=0.9',
          'Accept-Encoding': 'gzip, deflate, br',
        },
        timeout: TIMEOUT_MS,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects >= MAX_REDIRECTS) return reject(new Error('Too many redirects.'));
          return get(new URL(res.headers.location, url), redirects + 1).then(resolve, reject);
        }
        const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
        const stream = enc === 'gzip' ? res.pipe(zlib.createGunzip()) : enc === 'deflate' ? res.pipe(zlib.createInflate()) : enc === 'br' ? res.pipe(zlib.createBrotliDecompress()) : res;
        const chunks: Buffer[] = [];
        let size = 0;
        stream.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_BYTES) {
            req.destroy();
            return reject(new Error('The page is too large (over 4 MB).'));
          }
          chunks.push(c);
        });
        stream.on('end', () => resolve({ url: url.toString(), status, type: String(res.headers['content-type'] ?? ''), body: Buffer.concat(chunks) }));
        stream.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('The site took too long to respond.')));
    req.on('error', reject);
    req.end();
  });
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  copy: '©',
  reg: '®',
  trade: '™',
  euro: '€',
  pound: '£',
  cent: '¢',
  deg: '°',
  times: '×',
};

function decode(s: string) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Readable text from HTML: drops scripts, menus and footers, keeps headings, lists and tables. */
export function htmlToText(html: string): { title: string; text: string; links: { text: string; href: string }[] } {
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  let h = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|noscript|svg|template|iframe|head|canvas|form|select)\b[\s\S]*?<\/\1>/gi, ' ');
  const main = /<(main|article)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(h)?.[2];
  if (main && main.replace(/<[^>]+>/g, '').trim().length > 500) h = main;
  h = h.replace(/<(nav|footer|aside)\b[\s\S]*?<\/\1>/gi, ' ');

  const links: { text: string; href: string }[] = [];
  h = h.replace(/<a\b[^>]*href\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
    const t = decode(inner.replace(/<[^>]+>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();
    if (t && links.length < 200) links.push({ text: t, href: decode(href) });
    return ` ${inner} `;
  });

  const text = decode(
    h
      .replace(/<h([1-6])\b[^>]*>/gi, (_m, n) => `\n\n${'#'.repeat(Number(n))} `)
      .replace(/<\/h[1-6]>/gi, '\n')
      .replace(/<li\b[^>]*>/gi, '\n- ')
      .replace(/<(td|th)\b[^>]*>/gi, ' | ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?(p|div|section|tr|table|ul|ol|dl|dt|dd|blockquote|pre|header|figure|figcaption)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, text, links };
}

export async function fetchUrl(raw: string, start = 0, maxChars = 10_000, includeLinks = false): Promise<string> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`"${raw}" is not a valid web address. Include the https:// part.`);
  }
  const page = await get(url);
  if (page.status >= 400) throw new Error(`The site answered HTTP ${page.status} for ${page.url}. It may block automated readers; try another source.`);

  const type = page.type.toLowerCase();
  let title = '';
  let text: string;
  let links: { text: string; href: string }[] = [];
  if (type.includes('html') || (!type && /^\s*</.test(page.body.subarray(0, 200).toString()))) {
    ({ title, text, links } = htmlToText(page.body.toString('utf8')));
  } else if (type.startsWith('text/') || type.includes('json') || type.includes('xml')) {
    text = page.body.toString('utf8');
  } else {
    throw new Error(`The address returned ${page.type || 'an unknown type of file'}, which can't be read as text.`);
  }
  if (!text.trim()) throw new Error('The page has no readable text. It may need JavaScript to show its content; try another source.');

  const from = Math.max(0, Math.min(Math.floor(start) || 0, text.length));
  const size = Math.max(1000, Math.min(Math.floor(maxChars) || 10_000, 20_000));
  const slice = text.slice(from, from + size);
  const end = from + slice.length;
  const head = [`URL: ${page.url}`, title && `Title: ${title}`, `Showing characters ${from}–${end} of ${text.length}.`].filter(Boolean).join('\n');
  const more = end < text.length ? `\n\n[${text.length - end} more characters. Call fetch_url again with start=${end} to read on.]` : '';
  let linkList = '';
  if (includeLinks && links.length) {
    linkList =
      '\n\nLinks on the page:\n' +
      links
        .slice(0, 60)
        .map((l) => {
          let href = l.href;
          try {
            href = new URL(l.href, page.url).toString();
          } catch {
            /* keep as written */
          }
          return `- ${l.text.slice(0, 80)}: ${href}`;
        })
        .join('\n');
  }
  return `${head}\n\n${slice}${more}${linkList}`;
}

/** Local models have a small context (about 32k tokens): one big result can crowd out the task.
 *  Results of the tools Chief serves them are cut to this, keeping the start and the end. */
export const LOCAL_RESULT_CHARS = 6000;
export function shrink(text: string, limit = LOCAL_RESULT_CHARS): string {
  if (text.length <= limit) return text;
  const head = Math.floor(limit * 0.7);
  const tail = Math.floor(limit * 0.25);
  const cut = text.length - head - tail;
  return `${text.slice(0, head)}\n\n[… ${cut} characters cut here to fit your context. For a page, call fetch_url again with start=${head} (or a smaller max_chars) to read that part.]\n\n${text.slice(-tail)}`;
}
