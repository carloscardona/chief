import fs from 'node:fs';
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

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    watch: {
      // Live reload watches Chief's own source. The Mac app's build output stays out: a release
      // build puts a link to /Applications in mac/build/dmg, and following it walked every app on
      // the Mac until Chief ran out of file handles.
      ignored: ['**/mac/build', '**/mac/build/**', '**/mac/.build', '**/mac/.build/**', isLink],
    },
  },
});
