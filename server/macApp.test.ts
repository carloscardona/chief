// Run with: npx tsx server/macApp.test.ts
// The Mac app's choice of `node` for a developer build (mac/Sources/Chief/NodePick.swift): one on
// this Mac's own disk is preferred over one on an external drive, which macOS can hold after a rebuild.
// Compiles that file with a small Swift check program, so it needs macOS and swiftc.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const hasSwift = (() => {
  try {
    execFileSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (process.platform !== 'darwin' || !hasSwift) {
  console.log('skip  the Mac app checks need macOS and swiftc');
  process.exit(0);
}

const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-macapp-test-'));
const real = path.join(dir, 'node');
fs.writeFileSync(real, '#!/bin/sh\n', { mode: 0o755 });
fs.symlinkSync(real, path.join(dir, 'link'));

// Each line the check program prints is "label|result".
fs.writeFileSync(
  path.join(dir, 'main.swift'),
  `
let ext: (String) -> Bool = { $0.hasPrefix("/Volumes/") }
func show(_ s: String?) -> String { s ?? "none" }
print("internal first|" + show(NodePick.choose(["/Users/alex/.local/bin/node", "/opt/homebrew/bin/node"], external: ext)))
print("skips external|" + show(NodePick.choose(["/Volumes/FastSSD/node", "/opt/homebrew/bin/node"], external: ext)))
print("only external|" + show(NodePick.choose(["/Volumes/FastSSD/node"], external: ext)))
print("none|" + show(NodePick.choose([], external: ext)))
print("own disk file|" + String(NodePick.isExternal(CommandLine.arguments[1])))
print("own disk link|" + String(NodePick.isExternal(CommandLine.arguments[2])))
`,
);
const bin = path.join(dir, 'check');
execFileSync('xcrun', ['swiftc', '-o', bin, path.join(root, 'mac/Sources/Chief/NodePick.swift'), path.join(dir, 'main.swift')], { stdio: 'pipe' });
const out = Object.fromEntries(
  execFileSync(bin, [real, path.join(dir, 'link')], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((l) => l.split('|')),
);

t('a node on this Mac comes first, in PATH order', out['internal first'] === '/Users/alex/.local/bin/node', out['internal first']);
t('a node on an external drive is passed over when there’s another', out['skips external'] === '/opt/homebrew/bin/node', out['skips external']);
t('…but used when it’s the only one', out['only external'] === '/Volumes/FastSSD/node', out['only external']);
t('no node on the PATH gives none', out.none === 'none');
t('a file on this Mac’s own disk isn’t external', out['own disk file'] === 'false', out['own disk file']);
t('…and a link is followed to where the file really is', out['own disk link'] === 'false', out['own disk link']);
// Every mounted drive: Chief's answer matches what Disk Utility says about it.
for (const v of fs.existsSync('/Volumes') ? fs.readdirSync('/Volumes').map((n) => `/Volumes/${n}`) : []) {
  let info = '';
  try {
    if (fs.realpathSync(v) === '/') continue;
    info = execFileSync('diskutil', ['info', '-plist', v], { encoding: 'utf8' });
  } catch {
    continue;
  }
  const internal = /<key>Internal<\/key>\s*<true\/>/.test(info);
  const removable = /<key>(Removable|RemovableMedia|Ejectable)<\/key>\s*<true\/>/.test(info);
  const said = execFileSync(bin, [v, v], { encoding: 'utf8' }).includes('own disk file|true');
  t(`${v} is ${internal && !removable ? 'this Mac’s own' : 'external'}, as Disk Utility says`, said === (!internal || removable));
}

// Links in Chief's window (LinkRoute.swift): only Chief's own port stays in the window.
fs.mkdirSync(path.join(dir, 'links-src'));
fs.writeFileSync(
  path.join(dir, 'links-src', 'main.swift'),
  `
import Foundation
for raw in CommandLine.arguments.dropFirst() {
  let u = URL(string: raw)!
  print(raw + "|" + String(LinkRoute.isChief(u, port: 4477)) + "," + String(LinkRoute.mayOpen(u, port: 4477)))
}
`,
);
const links = path.join(dir, 'links');
execFileSync('xcrun', ['swiftc', '-o', links, path.join(root, 'mac/Sources/Chief/LinkRoute.swift'), path.join(dir, 'links-src', 'main.swift')], { stdio: 'pipe' });
const routes = Object.fromEntries(
  execFileSync(links, ['http://127.0.0.1:4477/?x', 'http://localhost:4477/', 'http://127.0.0.1:3000/', 'http://localhost:5173/', 'https://example.com/', 'file:///etc/hosts', 'javascript:alert(1)'], {
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
    .map((l) => l.split('|')),
);
t('Chief’s own address stays in the window', routes['http://127.0.0.1:4477/?x'] === 'true,false' && routes['http://localhost:4477/'] === 'true,false', routes);
t('a page on another port of this Mac opens in the browser', routes['http://127.0.0.1:3000/'] === 'false,true' && routes['http://localhost:5173/'] === 'false,true');
t('…as do websites', routes['https://example.com/'] === 'false,true');
t('the Open button can’t open files or scripts', routes['file:///etc/hosts'] === 'false,false' && routes['javascript:alert(1)'] === 'false,false');
const win = fs.readFileSync(path.join(root, 'mac/Sources/Chief/ChiefWindow.swift'), 'utf8');
t('the window decides with LinkRoute', /LinkRoute\.isChief\(url, port: Config\.port\)/.test(win) && /LinkRoute\.mayOpen\(url, port: Config\.port\)/.test(win));

const server = fs.readFileSync(path.join(root, 'mac/Sources/Chief/ServerProcess.swift'), 'utf8');
t('the app starts the server with the chosen node', /NodePick\.choose\(whichAll\("node"\)\)/.test(server));

fs.rmSync(dir, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
