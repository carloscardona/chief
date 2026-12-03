import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// A link inside the project (to /Applications, say) isn't followed: macOS's watcher ignores
// `followSymlinks: false`, so links are left out by name instead.
const isLink = (p: string) => {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

// Other copies of Chief (Claude Code worktrees) and the demo's data aren't Chief's source either.
// Matched from this folder, so running Chief from inside a worktree still reloads on its own edits.
const root = path.dirname(fileURLToPath(import.meta.url));
const notSource = (p: string) => /^(\.claude|\.chief-demo)(\/|$)/.test(path.relative(root, p));

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    watch: {
      // Live reload watches Chief's own source. The Mac app's build output stays out: a release
      // build puts a link to /Applications in mac/build/dmg, and following it walked every app on
      // the Mac until Chief ran out of file handles.
      ignored: ['**/mac/build', '**/mac/build/**', '**/mac/.build', '**/mac/.build/**', isLink, notSource],
    },
  },
});
