import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type ProxyOptions } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { DARK_THEME } from './src/theme/tokens.ts';

const backendTarget = process.env['LIQORA_BACKEND_URL'] ?? 'http://127.0.0.1:8787';
const backendWsTarget = backendTarget.replace(/^http/i, 'ws');

function attachDevOriginRewrite(
  proxy: Parameters<NonNullable<ProxyOptions['configure']>>[0],
): void {
  proxy.on('proxyReq', (proxyReq) => {
    proxyReq.setHeader('origin', backendTarget);
  });
  proxy.on('proxyReqWs', (proxyReq) => {
    proxyReq.setHeader('origin', backendTarget);
  });
}

const backendProxy: Record<string, ProxyOptions> = {
  '/api': {
    target: backendTarget,
    changeOrigin: true,
    configure: attachDevOriginRewrite,
  },
  '/ws': {
    target: backendWsTarget,
    ws: true,
    changeOrigin: true,
    configure: attachDevOriginRewrite,
  },
};

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon-180.png', 'wordmark.svg'],
      manifest: {
        name: 'LIQORA',
        short_name: 'LIQORA',
        description: 'Local-first deterministic SMC/ICT trading and safety workspace',
        theme_color: DARK_THEME.bgBase,
        background_color: DARK_THEME.bgBase,
        display: 'standalone',
        start_url: '/',
        icons: [
          {
            src: '/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff,woff2}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/ws/],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
            handler: 'NetworkOnly',
          },
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/ws'),
            handler: 'NetworkOnly',
          },
        ],
      },
    }),
  ],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: backendProxy,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
    proxy: backendProxy,
  },
});
