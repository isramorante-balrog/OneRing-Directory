import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
export default defineConfig({
  root: 'src/renderer', base: './', publicDir: '../../build/public', plugins: [react(), { name: 'text', transform: (code: string, id: string) => id.endsWith('.cs') ? { code: `export default ${JSON.stringify(code)}`, map: null } : undefined }],
  build: { outDir: '../../dist/renderer', emptyOutDir: true, target: ['chrome120', 'firefox128', 'safari17.4'], assetsInlineLimit: 0, chunkSizeWarningLimit: 3000 },
  test: { root: '.', include: ['test/unit/**/*.test.ts'], testTimeout: 30000 },
} as Parameters<typeof defineConfig>[0]);
