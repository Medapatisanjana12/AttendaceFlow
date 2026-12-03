import react from '@vitejs/plugin-react';
import { sentryVitePlugin } from '@sentry/bundler-plugins/vite';
import { defineConfig, loadEnv } from 'vite';

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const authToken = env.SENTRY_AUTH_TOKEN || process.env.SENTRY_AUTH_TOKEN;

  return {
    plugins: [
      react(),
      // Sentry Vite plugin must remain after all other plugins to upload source maps
      sentryVitePlugin({
        org: 'sanjana-l2',
        project: 'workly-frontend',
        authToken,
        telemetry: false,
      }),
    ],
    server: {
      host: true,
      port: 5173,
    },
  };
});
