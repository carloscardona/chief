// Pack Chief's server into one file for the downloadable app: node app/server/index.mjs, with the
// built interface next to it in app/dist (the same layout as the repo, so the server finds it).
// Usage: node scripts/bundle-server.mjs <out-dir>
import { build } from 'esbuild';
import path from 'node:path';

const out = process.argv[2];
if (!out) {
  console.error('Usage: node scripts/bundle-server.mjs <out-dir>');
  process.exit(1);
}

await build({
  entryPoints: ['server/index.ts'],
  outfile: path.join(out, 'server', 'index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // Only loaded when running from source (dev mode); the app serves the built interface.
  external: ['vite'],
  // CommonJS packages inside an ES module bundle still need require() for Node's built-ins.
  banner: { js: "import { createRequire as __chiefRequire } from 'node:module'; const require = __chiefRequire(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'warning',
});
console.log(`Server bundled into ${path.join(out, 'server', 'index.mjs')}`);
