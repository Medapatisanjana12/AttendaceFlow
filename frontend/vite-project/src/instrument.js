import * as Sentry from '@sentry/react';

const dsn = import.meta.env.VITE_SENTRY_DSN;
const isProd = import.meta.env.PROD;

if (dsn) {
  Sentry.init({
    dsn,
    environment: import.meta.env.VITE_SENTRY_ENV || (isProd ? 'production' : 'development'),
    release: import.meta.env.VITE_SENTRY_RELEASE || undefined,
    enableLogs: true,
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.consoleLoggingIntegration({ levels: ['warn', 'error'] }),
    ],
    // Capture 100% of traces locally for verification, 10% in production
    tracesSampleRate: isProd ? 0.1 : 1.0,
    tracePropagationTargets: [
      'localhost',
      /^\//,
      /^http:\/\/localhost:5000\/api/,
      /^https:\/\/attendaceflow-godr\.vercel\.app\/api/,
      /^https:\/\/attendaceflow\.onrender\.com\/api/,
    ],
  });
}

export default Sentry;
