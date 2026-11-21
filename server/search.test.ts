// Run with: npx tsx server/search.test.ts   (LIVE=1 also runs one real DuckDuckGo search)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-search-test-'));
process.env.CHIEF_SEARCH_GAP_MS = '0';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};
const fails_ = async (f: () => Promise<unknown>) => {
  try {
    await f();
    return '';
  } catch (e: any) {
    return String(e.message);
  }
};

const search = await import('./search.ts');
const { state, HOME } = await import('./store.ts');
const { check } = await import('./policy.ts');
const { workerTools } = await import('./tools.ts');

// ---- DuckDuckGo's HTML: an ad, a direct link, a wrapped link, entities in the snippet
const ddg = `
<div class="result results_links results_links_deep result--ad ">
  <h2 class="result__title"><a rel="nofollow" class="result__a" href="https://duckduckgo.com/y.js?ad_domain=ticketmaster.com&amp;ad_provider=bingv7aa">Tickets!</a></h2>
  <a class="result__snippet" href="#">Buy now</a>
</div>
<div class="result results_links results_links_deep web-result ">
  <h2 class="result__title"><a rel="nofollow" class="result__a" href="https://www.thesphere.com/shows/john-mayer">John Mayer Tickets | <b>Sphere</b></a></h2>
  <a class="result__snippet" href="https://www.thesphere.com/shows/john-mayer">John Mayer will perform at Sphere &amp; more &#x27;27</a>
</div>
<div class="result results_links results_links_deep web-result ">
  <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fsphere%3Fa%3D1&amp;rut=abc">Sphere address</a></h2>
  <a class="result__snippet" href="#">255 Sands Ave, Las Vegas</a>
</div>`;
const r = search.parseDuckDuckGo(ddg);
t(
  'ddg: ad dropped, two results',
  r.length === 2,
  r.map((x) => x.url),
);
t('ddg: title tags removed', r[0].title === 'John Mayer Tickets | Sphere', r[0].title);
t('ddg: snippet entities decoded', r[0].snippet === "John Mayer will perform at Sphere & more '27", r[0].snippet);
t('ddg: wrapped link unwrapped', r[1].url === 'https://example.com/sphere?a=1', r[1].url);

// ---- Brave's JSON
const b = search.parseBrave({
  web: {
    results: [
      { title: 'Sphere <strong>Las Vegas</strong>', url: 'https://www.thesphere.com/', description: 'The venue' },
      { title: 'bad', url: 'javascript:alert(1)' },
    ],
  },
});
t('brave: parsed, bad links dropped', b.length === 1 && b[0].title === 'Sphere Las Vegas' && b[0].snippet === 'The venue', b);
t('brave: empty reply → no results', search.parseBrave({}).length === 0);

// ---- searching through a fake network
let calls = 0;
let reply = { status: 200, body: ddg };
search.net.fetch = (async (url: string, init?: any) => {
  calls++;
  if (url.includes('brave.com')) {
    const auth = init?.headers?.['X-Subscription-Token'];
    if (auth !== 'BSA-test-key-1234') return new Response('no', { status: 401 });
    return new Response(JSON.stringify({ web: { results: [{ title: 'From Brave', url: 'https://brave.example/', description: 'x' }] } }), { status: 200 });
  }
  return new Response(reply.body, { status: reply.status });
}) as any;

state.settings.localSearch = 'duckduckgo';
let res = await search.searchWeb('Sphere Las Vegas', 5);
t('search: DuckDuckGo results', res.length === 2 && calls === 1, res.length);
res = await search.searchWeb('  sphere   las vegas ', 5);
t('search: same query is cached', calls === 1, calls);
const text = await search.searchText('Sphere Las Vegas', 5);
t('search: text lists results and says to use fetch_url', /^1\. John Mayer/.test(text) && /fetch_url/.test(text), text.slice(0, 80));

reply = { status: 202, body: '<html>anomaly detected</html>' };
let msg = await fails_(() => search.searchWeb('blocked please', 5));
t('search: a block page gives a clear error', /refusing searches/.test(msg) && /Do not call search_web again/.test(msg), msg);
reply = { status: 200, body: ddg };
const before = calls;
msg = await fails_(() => search.searchWeb('another query after the block', 5));
t('search: after a block, DuckDuckGo is left alone for a while', calls === before && /unavailable until/.test(msg) && search.searchBlockedUntil() > Date.now(), msg);
search.resetSearch();

// ---- Brave key
state.settings.localSearch = 'brave';
msg = await fails_(() => search.searchWeb('no key yet', 5));
t('brave: no key → says so', /no Brave API key/.test(msg), msg);
msg = await fails_(async () => search.saveBraveKey('short'));
t('brave: a bad key is refused', /doesn’t look like/.test(msg), msg);
search.saveBraveKey('BSA-test-key-1234');
const file = path.join(HOME, 'search.json');
t('brave: key file is private (600)', (fs.statSync(file).mode & 0o777) === 0o600);
t('brave: UI sees only the ending', state.search.braveKey === 'ending …1234' && !JSON.stringify(state.search).includes('BSA-test'), state.search);
res = await search.searchWeb('from brave', 3);
t('brave: results come from Brave', res[0]?.title === 'From Brave', res);
search.saveBraveKey('');
t('brave: key removed', !fs.existsSync(file) && state.search.braveKey === null);

// ---- off
state.settings.localSearch = 'off';
msg = await fails_(() => search.searchWeb('anything', 5));
t('off: searching is refused with a reason', /switched off/.test(msg), msg);

// ---- the tool and its permission
t('tool: search_web is served to local workers', !!workerTools.search_web);
t('policy: search_web needs no OK', check('mcp__web__search_web', { query: 'x' }, '/tmp').ask === false);

// ---- one real search
if (process.env.LIVE === '1') {
  state.settings.localSearch = 'duckduckgo';
  const fake = search.net.fetch;
  search.net.fetch = (u: string, i?: any) => fetch(u, i);
  const live = await search.searchText('Sphere Las Vegas address', 3).catch((e) => `ERROR ${e.message}`);
  console.log('\nLIVE:\n' + live);
  t('live: DuckDuckGo answered', /^1\. /.test(live));
  search.net.fetch = fake;
}

// ---- the rate limit
state.settings.localSearch = 'duckduckgo';
let limited = '';
for (let i = 0; i < 25 && !limited; i++) limited = await fails_(() => search.searchWeb(`query number ${i}`, 5));
t('rate limit: stops after 12 a minute', /Too many searches/.test(limited), limited);

// ---- big results are cut for local workers only
const tmod = await import('./tools.ts');
const big = 'START ' + 'x'.repeat(20_000) + ' END';
const cutText = tmod.shrink(big);
t('shrink: keeps the start and the end, with a marker', cutText.length < 6300 && cutText.startsWith('START') && cutText.endsWith('END') && /characters cut here/.test(cutText), cutText.length);
t('shrink: short results are untouched', tmod.shrink('hello') === 'hello');
const callVia = async (h: any, name: string) => {
  let body: any;
  await h(
    { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } } },
    { json: (o: any) => (body = o), status: () => ({ end() {} }), set: () => ({ end() {} }) },
  );
  return body.result.content[0].text as string;
};
(tmod.workerTools as any).big_test = { description: 'x', schema: {}, run: () => big };
(tmod.tools as any).big_test = { description: 'x', schema: {}, run: () => big };
t('a local worker gets the cut result', (await callVia(tmod.workerMcpHandler, 'big_test')).length < 6300);
t("Chief's own tools aren't cut", (await callVia(tmod.mcpHandler, 'big_test')).length === big.length);
delete (tmod.workerTools as any).big_test;
delete (tmod.tools as any).big_test;
const { workerSystem } = await import('./prompts.ts');
const w = (provider: string) => workerSystem({ id: 'a', provider, cwd: '/tmp/x', access: [] } as any);
t(
  "local workers are told to keep output small; Claude and Codex workers aren't",
  /Pipe long command output/.test(w('local')) && !/Pipe long command output/.test(w('claude')) && !/Pipe long command output/.test(w('codex')),
);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
