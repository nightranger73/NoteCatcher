import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';

const host = process.env.TAURI_DEV_HOST;
const localesSourceDir = path.resolve(__dirname, '../../packages/i18n/locales');

/**
 * Exposes external JSON locale files at `/locales/<code>.json` in dev
 * and copies them into `dist/locales/<code>.json` on production build.
 */
function externalLocalesPlugin(): Plugin {
  return {
    name: 'notecatcher-external-locales',
    configureServer(server) {
      server.middlewares.use('/locales', (req, res, next) => {
        const clean = (req.url ?? '').replace(/^\/+/, '').split('?')[0] ?? '';
        if (!/^[a-z]{2}\.json$/.test(clean)) return next();
        const filePath = path.join(localesSourceDir, clean);
        if (!fs.existsSync(filePath)) return next();
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        fs.createReadStream(filePath).pipe(res);
      });
    },
    closeBundle() {
      const targetDir = path.resolve(__dirname, 'dist/locales');
      fs.mkdirSync(targetDir, { recursive: true });
      for (const file of fs.readdirSync(localesSourceDir)) {
        if (file.endsWith('.json')) {
          fs.copyFileSync(path.join(localesSourceDir, file), path.join(targetDir, file));
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), externalLocalesPlugin()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
});
