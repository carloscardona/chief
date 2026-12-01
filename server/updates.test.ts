// Run with: npx tsx server/updates.test.ts
// "A new version is available": comparing versions, reading GitHub's answer, and closing the notice.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-updates-test-'));
let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${JSON.stringify(got)}`);
};

// A stand-in for GitHub's "latest release" answer.
let reply: { status: number; body: unknown } = { status: 200, body: {} };
const server = http.createServer((_req, res) => {
  res.writeHead(reply.status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(reply.body));
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
process.env.CHIEF_UPDATE_URL = `http://127.0.0.1:${(server.address() as any).port}/latest`;
process.env.CHIEF_VERSION = '0.1.7';
// The downloaded app runs where there's no package.json, so the version it passes counts.
const repoDir = process.cwd();
process.chdir(process.env.CHIEF_HOME);

const { state } = await import('./store.ts');
const { isNewer, checkForUpdate, dismissUpdate, currentVersion } = await import('./updates.ts');

// ---- which version is running
const pkg = JSON.parse(fs.readFileSync(path.join(repoDir, 'package.json'), 'utf8')).version;
t('the downloaded app: the version it passes', currentVersion() === '0.1.7');
t('running from source (a developer build): the project’s own version, not the app it was built as', currentVersion(repoDir) === pkg && pkg !== '0.1.7', pkg);

// ---- comparing versions
t('0.1.8 is newer than 0.1.7', isNewer('v0.1.8', '0.1.7'));
t('0.1.10 is newer than 0.1.9 (not compared as text)', isNewer('v0.1.10', '0.1.9'));
t('0.2 is newer than 0.1.9', isNewer('0.2', '0.1.9'));
t('the same version isn’t newer', !isNewer('v0.1.7', '0.1.7'));
t('an older one isn’t', !isNewer('v0.1.6', '0.1.7'));
t('a tag that isn’t a version isn’t', !isNewer('nightly', '0.1.7') && !isNewer('v0.2.0-beta', '0.1.7'));
t('an unknown current version shows nothing', !isNewer('v0.1.8', ''));

// ---- reading GitHub's answer
const url = 'https://github.com/carloscardona/chief/releases/tag/v0.1.8';
reply = { status: 200, body: { tag_name: 'v0.1.8', html_url: url } };
await checkForUpdate();
t('a newer release is noticed, with its page', state.update.latest === '0.1.8' && state.update.url === url && state.update.current === '0.1.7', state.update);

reply = { status: 200, body: { tag_name: 'v0.1.9', html_url: 'https://evil.example/download' } };
await checkForUpdate();
t('a link outside the repo’s releases is never shown', state.update.latest === '0.1.9' && state.update.url === 'https://github.com/carloscardona/chief/releases/latest', state.update.url);

reply = { status: 404, body: { message: 'Not Found' } };
await checkForUpdate();
t('a private or missing repo is a problem, keeping what was known', !!state.update.problem && /private/.test(state.update.problem) && state.update.latest === '0.1.9', state.update.problem);

reply = { status: 200, body: { tag_name: 'v0.1.7', html_url: url } };
await checkForUpdate();
t('up to date: no notice, no problem', !state.update.latest && !state.update.url && !state.update.problem && !!state.update.checkedAt);

reply = { status: 200, body: { tag_name: 'v0.2.0', html_url: url, prerelease: true } };
await checkForUpdate();
t('a pre-release isn’t offered', !state.update.latest);

// ---- Download starts the installer
const dl = (name: string, link?: string) => ({ name, browser_download_url: link ?? `https://github.com/carloscardona/chief/releases/download/v0.1.8/${name}` });
reply = { status: 200, body: { tag_name: 'v0.1.8', html_url: url, assets: [dl('Chief.dmg'), dl('Chief-0.1.8.dmg')] } };
await checkForUpdate();
t(
  'Download goes straight to the versioned installer, and the page stays for what’s new',
  state.update.download === 'https://github.com/carloscardona/chief/releases/download/v0.1.8/Chief-0.1.8.dmg' && state.update.url === url,
  state.update,
);
reply = { status: 200, body: { tag_name: 'v0.1.8', html_url: url, assets: [dl('Chief.dmg')] } };
await checkForUpdate();
t('…else the plain Chief.dmg', !!state.update.download?.endsWith('/v0.1.8/Chief.dmg'));
reply = { status: 200, body: { tag_name: 'v0.1.8', html_url: url, assets: [dl('Chief-0.1.8.dmg', 'https://evil.example/Chief-0.1.8.dmg')] } };
await checkForUpdate();
t('an installer link outside Chief’s releases is never used', !state.update.download && state.update.url === url);
reply = { status: 200, body: { tag_name: 'v0.1.8', html_url: url, assets: [dl('Chief-0.1.8.dmg', 'https://github.com/carloscardona/chief/releases/download/../../../someone/else.dmg')] } };
await checkForUpdate();
t('…nor one that climbs out of them with ../', !state.update.download);
reply = { status: 200, body: { tag_name: 'v0.1.8', html_url: url } };
await checkForUpdate();
t('with no installer listed, Download opens the release page as before', !state.update.download && state.update.url === url);

// ---- closing the notice
reply = { status: 200, body: { tag_name: 'v0.1.8', html_url: url } };
await checkForUpdate();
dismissUpdate('0.1.5');
t('closing an old version does nothing', state.update.dismissed !== '0.1.5');
dismissUpdate('0.1.8');
t('closed for 0.1.8', state.update.dismissed === '0.1.8');
reply = { status: 200, body: { tag_name: 'v0.1.9', html_url: url } };
await checkForUpdate();
t('…and shown again for 0.1.9', state.update.latest === '0.1.9' && state.update.dismissed !== state.update.latest);

server.close();
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
