// Run with: npm test (or npx tsx server/pmTold.test.ts)
// Chief's own replies say who answered, and "What Chief was told" shows the last turn's
// instructions with every key and token hidden.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-told-test-'));
process.env.CHIEF_MOCK = '1';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 30_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (f()) return true;
    await sleep(50);
  }
  return false;
};

const { state, readEvents } = await import('./store.ts');
const agents = await import('./agents.ts');
const tools = await import('./tools.ts');
const { hideSecrets, toldView, notePmTurn, replyInfo } = await import('./pmTold.ts');
const { setUiKey, newKey } = await import('./uiKey.ts');
const { PM_SYSTEM, pmPrompt } = await import('./prompts.ts');
agents.connectTools('', tools.callTool);
state.settings.pmProvider = 'mock';
state.settings.defaultWorkerProvider = 'mock';
const pm = agents.pm();
pm.provider = 'mock';

/** The first thing that still looks like a key or token, if any. */
function keyLike(s: string): string | undefined {
  const known = /\b(sk|pk|rk|ghp|gho|ghs|github_pat|xox[abps]|glpat|AKIA)[-_]?[A-Za-z0-9_-]{16,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./.exec(s);
  if (known) return known[0];
  return (s.match(/[A-Za-z0-9_+=-]{32,}/g) ?? []).find((m) => (/[a-z]/.test(m) && /[A-Z]/.test(m) && /\d/.test(m)) || /^[0-9a-f]+$/i.test(m));
}

// ---- hiding secrets
const appKey = newKey();
setUiKey(appKey);
/** Fake keys, put together at run time so the source holds nothing key-shaped for scanners. */
const fake = (prefix: string, rest: string) => prefix + rest;
const leaky = [
  `the app key is ${appKey}`,
  `openrouter key ${fake('sk', '-or-v1-0123456789abcdef0123456789abcdef')}`,
  `github ${fake('ghp', '_ABCDEFGHIJKLMNOPQRSTUVwxyz0123')}`,
  'Authorization: Bearer abc.def-ghijklmnop1234',
  'api_key=tok12345 and token: "tok67890"',
  'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
  'http://127.0.0.1:4477/mcp/gate/0123456789abcdef0123',
  fake('AKIA', 'IOSFODNN7EXAMPLE1234'),
  `slack ${fake('xox', 'b-1234567890-abcdefghijklmnop')}`,
].join('\n');
const hidden = hideSecrets(leaky);
t('the app key is hidden', !hidden.includes(appKey));
t('provider keys are hidden', !hidden.includes('sk-or-v1') && !hidden.includes('ghp_') && !hidden.includes('xoxb-'));
t('bearer and key=value secrets are hidden', !hidden.includes('ghijklmnop1234') && !hidden.includes('tok12345') && !hidden.includes('tok67890'));
t('a signed token is hidden', !hidden.includes('SflKxwRJ'));
t('a link with a secret path is cut', !hidden.includes('0123456789abcdef0123'));
t('nothing key-like is left', !keyLike(hidden));
const plain = 'Plan a 5-day trip to Lisbon on 2026-05-04 for two. Project p_ab12cd, folder /Users/alex/Projects/LisbonTrip2026/notes.md, id 550e8400-e29b-41d4-a716-446655440000.';
t('ordinary text, dates, paths and ids are left alone', hideSecrets(plain) === plain, hideSecrets(plain));

// ---- the real prompt Chief is sent has nothing key-like in it, even with keys set up
state.openrouter = { key: '…3f9a', remaining: 4.2, checkedAt: Date.now() };
state.stav = { key: '…77c1', usage: 1.5, checkedAt: Date.now() };
state.search = { braveKey: 'keychain:brave' };
const prompt = pmPrompt(state, ['What’s the latest?'], [], [], [], 'main');
t('Chief’s message has no key-like strings', !keyLike(prompt) && !prompt.includes(appKey), keyLike(prompt));
t('Chief’s standing instructions have no key-like strings', !keyLike(PM_SYSTEM));

// ---- what's kept, and the view
notePmTurn(pm, `${PM_SYSTEM}\nkey ${appKey}`, `${prompt}\n${fake('sk', '-or-v1-0123456789abcdef0123456789abcdef')}`);
const view = toldView('main')!;
t('the view has the last turn', !!view && view.prompt.includes('<state>') && view.system.includes('You are Chief'));
t('the view has no key-like strings', !keyLike(view.prompt) && !keyLike(view.system) && !JSON.stringify(view).includes(appKey));
t('another conversation has nothing yet', toldView('p_nothing') === null);
t('workers get no reply line', Object.keys(replyInfo({ ...pm, role: 'worker' })).length === 0);

// ---- a real turn: the reply's result says who answered and how many actions
const before = readEvents('pm').length;
agents.userMessage('Plan a weekend trip to Denver for two in May.');
await until(
  () =>
    pm.status !== 'running' &&
    !state.pmInbox.length &&
    readEvents('pm')
      .slice(before)
      .some((e) => e.kind === 'result'),
);
const result = readEvents('pm')
  .slice(before)
  .find((e) => e.kind === 'result');
t('Chief’s result carries who answered', result?.reply?.provider === 'mock', result?.reply);
const toolsRun = readEvents('pm')
  .slice(before)
  .filter((e) => e.kind === 'tool' && !e.parentToolId).length;
t('and how many actions it took', result?.reply?.steps === toolsRun, { steps: result?.reply?.steps, toolsRun });
t('and no cost on a free provider', result?.reply?.costUsd === undefined);
const after = toldView('main')!;
t('the view now has this turn', after.prompt.includes('Denver') && after.provider === 'mock');

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
