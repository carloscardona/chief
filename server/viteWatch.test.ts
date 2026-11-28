// Run with: npx tsx server/viteWatch.test.ts
// Live reload (vite.config.ts) watches Chief's own source, not build output. A release build makes
// mac/build/dmg with a link to /Applications; a running Chief used to follow it into every app on
// the Mac, run out of file handles and crash.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const repo = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chief-vitewatch-test-')));
const root = path.join(dir, 'project');
const apps = path.join(dir, 'apps'); // stands in for /Applications
const put = (f: string, text = 'x') => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
put(path.join(root, 'index.html'), '<!doctype html><div id="root"></div>');
put(path.join(root, 'src/main.tsx'), 'export {};');
put(path.join(apps, 'Some.app/Contents/Info.plist'));
put(path.join(root, 'mac/build/Chief.app/Contents/Info.plist'));
put(path.join(root, 'mac/.build/release/Chief'));
put(path.join(root, 'dist/index.html'));
fs.mkdirSync(path.join(root, 'mac/build/dmg'), { recursive: true });
fs.symlinkSync(apps, path.join(root, 'mac/build/dmg/Applications'));
fs.symlinkSync(apps, path.join(root, 'linked-apps'));

const vite = await createServer({ configFile: path.join(repo, 'vite.config.ts'), root, logLevel: 'silent', server: { middlewareMode: true, hmr: false } });
// The watcher walks the folder after it starts: wait until it has reached the source, then a moment more.
for (let i = 0; i < 100 && !Object.keys(vite.watcher.getWatched()).some((d) => d.endsWith(path.sep + 'src')); i++) await new Promise((r) => setTimeout(r, 50));
await new Promise((r) => setTimeout(r, 500));
const watched = Object.keys(vite.watcher.getWatched()).map((d) => path.relative(root, d));
const sees = (p: string) => watched.some((d) => d === p || d.startsWith(p + path.sep));

t('Chief’s own source is still watched', sees('src'), watched);
t('the Mac app’s build folder isn’t', !sees('mac/build') && !sees('mac/.build'), watched);
const all = Object.keys(vite.watcher.getWatched());
t('…so the link to Applications a release build makes isn’t followed', !watched.some((d) => d.includes('dmg')) && !all.some((d) => d.startsWith(apps)), watched);
t('the built web page (dist) isn’t watched', !sees('dist'), watched);
t('a link elsewhere in the folder isn’t followed out of it', !watched.some((d) => d.includes('Some.app')), watched);

const changed = new Promise<string>((resolve) => {
  vite.watcher.on('change', (f) => resolve(f));
  setTimeout(() => resolve(''), 5000);
});
fs.writeFileSync(path.join(root, 'src/main.tsx'), 'export const x = 1;');
t('editing a source file is still noticed (live reload works)', (await changed).endsWith(path.join('src', 'main.tsx')));

await vite.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
