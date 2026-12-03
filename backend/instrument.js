const Sentry = require('@sentry/node');

const dsn = String(process.env.SENTRY_DSN || '').trim();
const isProd =
  process.env.NODE_ENV === 'production' ||
  String(process.env.VERCEL_ENV || '').toLowerCase() === 'production' ||
  String(process.env.RENDER || '').toLowerCase() === 'true';

if (dsn) {
  Sentry.init({
    dsn,
    environment:
      process.env.SENTRY_ENV ||
      process.env.VERCEL_ENV ||
      (isProd ? 'production' : 'development'),
    release:
      process.env.SENTRY_RELEASE ||
      process.env.VERCEL_GIT_COMMIT_SHA ||
      process.env.RENDER_GIT_COMMIT ||
      undefined,
    enableLogs: true,
    integrations: [
      Sentry.consoleLoggingIntegration({ levels: ['warn', 'error'] }),
    ],
    // 100% of traces locally for verification, 10% in production
    tracesSampleRate: isProd ? 0.1 : 1.0,
    beforeSend(event) {
      const secrets = [
        process.env.SMTP_APP_PASSWORD,
        process.env.RESEND_API_KEY,
        process.env.SUPABASE_SERVICE_ROLE_KEY,
        process.env.JWT_SECRET,
      ].filter(Boolean);
      if (secrets.length > 0 && event?.message) {
        for (const secret of secrets) {
          event.message = event.message.split(secret).join('[Filtered]');
        }
      }
      return event;
    },
  });
}

module.exports = Sentry;
