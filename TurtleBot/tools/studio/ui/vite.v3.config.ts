import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// The 3.0 interface: sources in v3/, built to ../web/v3 and served by Studio at /v3/.
// Dev only: the proxy forwards /api to a running Studio, for example
//   python studio.py --fake --no-browser --stay-open --port 8790
// Then `npm run dev:v3` and open http://localhost:5174/v3/?token=<token printed by Studio>.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  const STUDIO = 'http://127.0.0.1:' + (env.STUDIO_PORT || '8790');
  return {
    root: 'v3',
    base: '/v3/',
    plugins: [react()],
    build: {
      outDir: '../../web/v3',
      emptyOutDir: true,
      target: 'es2020',
      sourcemap: false,
    },
    server: {
      port: Number(env.DEV_PORT_V3 || 5174),
      strictPort: false,
      proxy: {
        '/api': {
          target: STUDIO,
          changeOrigin: true,
          configure: (proxy) => {
            // Studio only accepts requests whose Origin is its own address.
            proxy.on('proxyReq', (proxyReq) => {
              if (proxyReq.getHeader('origin')) proxyReq.setHeader('origin', STUDIO);
            });
          },
        },
      },
    },
  };
});
