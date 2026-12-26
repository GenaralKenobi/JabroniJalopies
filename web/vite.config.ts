/// <reference types="vitest/config" />
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** Writes sw.js, the file that lets the website open with no signal, listing everything in the build. */
function offlineCopy(): Plugin {
  let outDir = '';
  return {
    name: 'offline-copy',
    apply: 'build',
    configResolved(config) { outDir = join(config.root, config.build.outDir); },
    closeBundle() {
      const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && !['sw.js', 'licenses.txt'].includes(f.name))
        .map((f) => join(f.parentPath, f.name)).sort();
      const source = readFileSync(join(import.meta.dirname, 'sw/sw.js'), 'utf8');
      const hash = createHash('sha256').update(source);
      for (const file of files) hash.update(file.slice(outDir.length)).update(readFileSync(file));
      const paths = files.map((f) => f.slice(outDir.length).replaceAll('\\', '/')).map((p) => (p === '/index.html' ? '/' : p));
      writeFileSync(join(outDir, 'sw.js'), source
        .replace('__VERSION__', hash.digest('hex').slice(0, 12)).replace('__FILES__', JSON.stringify(paths)));
    },
  };
}

export default defineConfig({
  plugins: [react(), offlineCopy()],
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        // Libraries go in their own files, which only change when a library is updated. Phones keep
        // them cached, so after each website update they download just the app's own code (~50 KB).
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          return /node_modules\/(@firebase|firebase|re2js|idb|tslib)\//.test(id) ? 'firebase' : 'vendor';
        },
      },
    },
  },
  test: { include: ['tests/**/*.test.ts'] },
});
