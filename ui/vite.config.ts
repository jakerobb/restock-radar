/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin, type ProxyOptions } from 'vite';

// `npm run dev` proxies the API to a Go server on :8080 (see the README).
const api = process.env.API_URL ?? 'http://localhost:8080';

/**
 * The public site's installable web app (pwa/): the web app manifest, its icons and the service worker that shows push
 * alerts. Only the public build has them, at the site's root under fixed names (the service worker's address is
 * what the browser knows it by), and `npm run dev:public` serves them the same way. The LAN build has none: it
 * neither subscribes nor installs. The icons are drawn from pwa/icon-full.svg and public/favicon.svg.
 */
const PWA_FILES = [
  'sw.js',
  'manifest.webmanifest',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
  'apple-touch-icon.png',
];

function installableApp(): Plugin {
  const dir = join(import.meta.dirname, 'pwa');
  const types: Record<string, string> = {
    '.js': 'text/javascript',
    '.webmanifest': 'application/manifest+json',
    '.png': 'image/png',
  };
  return {
    name: 'restock-radar-installable-app',
    transformIndexHtml: () => [
      { tag: 'link', attrs: { rel: 'manifest', href: '/manifest.webmanifest' }, injectTo: 'head' },
      { tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' }, injectTo: 'head' },
      { tag: 'meta', attrs: { name: 'theme-color', content: '#1b5fd6' }, injectTo: 'head' },
    ],
    generateBundle() {
      for (const name of PWA_FILES) {
        this.emitFile({ type: 'asset', fileName: name, source: readFileSync(join(dir, name)) });
      }
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = req.url?.split('?')[0]?.slice(1) ?? '';
        if (!PWA_FILES.includes(name)) {
          return next();
        }
        res.setHeader('Content-Type', types[name.slice(name.lastIndexOf('.'))] ?? 'application/octet-stream');
        res.end(readFileSync(join(dir, name)));
      });
    },
  };
}

/** A PR preview's build (VITE_PREVIEW_PR, see src/api/site.ts) names the PR in the tab title too. */
function previewTitle(pr: string | undefined): Plugin {
  return {
    name: 'restock-radar-preview-title',
    transformIndexHtml: (html) =>
      pr && /^\d+$/.test(pr)
        ? html.replace('<title>Restock Radar</title>', `<title>PR #${pr} · Restock Radar</title>`)
        : html,
  };
}

export default defineConfig(({ mode }) => {
  const isPublic = mode === 'public';
  // `npm run dev:public` reads the live site's published snapshot, and sends /api/ to a local Worker (`npm run dev`
  // in worker/), so the subscribe flow can be tried end to end. Set PUBLIC_SITE or ALERTS_API to point elsewhere.
  const site = process.env.PUBLIC_SITE ?? 'https://restock-radar.dev';
  const alerts = process.env.ALERTS_API ?? 'http://localhost:8787';
  const proxy: Record<string, string | ProxyOptions> = isPublic
    ? {
        '/latest.json': { target: site, changeOrigin: true },
        '/snap': { target: site, changeOrigin: true },
        '/api': { target: alerts, changeOrigin: true },
      }
    : { '/v1': api, '/health': api };
  return {
    plugins: [
      react(),
      tailwindcss(),
      previewTitle(process.env.VITE_PREVIEW_PR),
      ...(isPublic ? [installableApp()] : []),
    ],
    server: { proxy },
    build: { outDir: 'dist', emptyOutDir: true },
    test: {
      environment: 'jsdom',
      globals: true,
      setupFiles: ['./src/test/setup.ts'],
      css: false,
    },
  };
});
