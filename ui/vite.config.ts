import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: here('.'),
  base: '/',
  plugins: [react()],
  build: {
    outDir: here('./dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: Object.fromEntries(
        [['index', './index.html'], ['harness', './harness.html']].filter(([, f]) => existsSync(here(f))).map(([k, f]) => [k, here(f)]),
      ),
    },
  },
});
