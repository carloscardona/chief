// Run with: npx tsx server/secrets.test.ts
// Secrets move from Chief's config files into the Keychain. Uses a throwaway Keychain service
// name, removed at the end, so Chief's real items are never touched.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-secrets-test-'));
const SERVICE = `Chief-test-${process.pid}`;
process.env.CHIEF_HOME = home;
process.env.CHIEF_MOCK = '1';
process.env.CHIEF_SECRETS = 'keychain';
process.env.CHIEF_KEYCHAIN_SERVICE = SERVICE;

// The Keychain, and /usr/bin/security, exist only on macOS (where Chief runs).
if (process.platform !== 'darwin') {
  console.log('skip  the Keychain checks need macOS');
  process.exit(0);
}

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};
const kc = (name: string) => {
  try {
    return execFileSync('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', name, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\n$/, '');
  } catch {
    return undefined;
  }
};
const file = (f: string) => JSON.parse(fs.readFileSync(path.join(home, f), 'utf8'));
const cleanup = () => {
  for (;;) {
    try {
      execFileSync('/usr/bin/security', ['delete-generic-password', '-s', SERVICE], { stdio: 'ignore' });
    } catch {
      break;
    }
  }
};

try {
  // Old-style files with the secrets in plain text, as before this change.
  const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.test-token.sig';
  fs.writeFileSync(
    path.join(home, 'n8n.json'),
    JSON.stringify({ instances: { local: { url: 'http://localhost:5678', token: TOKEN, modes: {} } }, eventsUrl: 'http://localhost:5678/webhook/x', eventsSecret: 'chief_evt_abc' }),
  );
  fs.writeFileSync(path.join(home, 'bot-webhook.json'), JSON.stringify({ url: 'https://example.com/hook', key: 'Bearer sk "quoted" key', keyHeader: 'Authorization' }));
  fs.writeFileSync(path.join(home, 'push.json'), JSON.stringify({ publicKey: 'pub', privateKey: 'priv-key-123', devices: [] }));
  fs.writeFileSync(path.join(home, 'search.json'), JSON.stringify({ braveKey: 'BSA-test-key-0001' }));

  const n8n = await import('./n8n.ts');
  t('n8n token moves to the Keychain', kc('n8n.local.token') === TOKEN && file('n8n.json').instances.local.token === 'keychain:n8n.local.token');
  t('… and so does the events secret', kc('n8n.eventsSecret') === 'chief_evt_abc' && file('n8n.json').eventsSecret === 'keychain:n8n.eventsSecret');
  t('… while Chief still has the real token in memory', n8n.connected().includes('local'));
  t('the file holds no secret any more', !fs.readFileSync(path.join(home, 'n8n.json'), 'utf8').includes('test-token'));

  const wh = await import('./webhook.ts');
  t('a webhook key with quotes moves too', kc('webhook.key') === 'Bearer sk "quoted" key' && file('bot-webhook.json').key === 'keychain:webhook.key');

  const push = await import('./push.ts');
  push.startPush();
  t('the phone-alert private key moves', kc('push.privateKey') === 'priv-key-123' && file('push.json').privateKey === 'keychain:push.privateKey' && push.publicKey() === 'pub');

  const search = await import('./search.ts');
  search.publishSearch();
  const { state } = await import('./store.ts');
  t(
    'the Brave key moves, and Settings still shows its ending',
    kc('brave.key') === 'BSA-test-key-0001' && file('search.json').braveKey === 'keychain:brave.key' && state.search?.braveKey === 'ending …0001',
  );

  // A second start reads them back from the Keychain.
  const sec = await import('./secrets.ts');
  t('reading back gives the real value', sec.reveal('x', 'keychain:n8n.local.token') === TOKEN);

  // If the Keychain can't give a value, the mark stays, so saving again never erases it.
  t('a missing item keeps its mark', sec.reveal('gone.key', 'keychain:gone.key') === 'keychain:gone.key' && sec.hide('gone.key', 'keychain:gone.key') === 'keychain:gone.key');

  // Removing a setting removes its secret.
  wh.removeWebhook();
  t('removing the webhook removes its key', kc('webhook.key') === undefined);
  n8n.removeEvents();
  t('turning off events removes the events secret', kc('n8n.eventsSecret') === undefined && kc('n8n.local.token') === TOKEN);
} finally {
  cleanup();
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
