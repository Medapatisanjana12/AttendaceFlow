/**
 * Centralized Frontend / Activation URL Resolution
 *
 * Prevents localhost URLs from ever being embedded in production emails while
 * supporting local development cleanly.
 *
 * Resolution priority in Production (NODE_ENV=production, RENDER=true, RENDER_EXTERNAL_URL set,
 * or non-localhost request host):
 *   1. Non-local explicit override / FRONTEND_URL / EMPLOYEE_PORTAL_URL / FRONTEND_BASE_URL
 *   2. RENDER_EXTERNAL_URL (auto-injected by Render at runtime)
 *   3. Incoming request's non-local Origin / X-Forwarded-Host origin
 *   4. Reject with explicit configuration error (never fall back to localhost in production!)
 */

function sanitizeBaseUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (!['http:', 'https:'].includes(parsed.protocol)) return '';
    return `${parsed.protocol}//${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function isLocalUrl(rawUrl) {
  const clean = sanitizeBaseUrl(rawUrl);
  if (!clean) return false;
  try {
    const { hostname } = new URL(clean);
    const host = hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '[::1]'
    );
  } catch {
    return false;
  }
}

function isProductionRuntime() {
  return (
    process.env.NODE_ENV === 'production' ||
    String(process.env.RENDER || '').toLowerCase() === 'true' ||
    Boolean(sanitizeBaseUrl(process.env.RENDER_EXTERNAL_URL))
  );
}

function extractRequestOrigin(req) {
  if (!req) return '';
  const headerOrigin = sanitizeBaseUrl(req.headers?.origin || req.get?.('origin') || '');
  if (headerOrigin) return headerOrigin;

  const referer = req.headers?.referer || req.get?.('referer') || '';
  if (referer) {
    try {
      const u = new URL(referer);
      const refOrigin = sanitizeBaseUrl(`${u.protocol}//${u.host}`);
      if (refOrigin) return refOrigin;
    } catch (_) {}
  }

  const forwardedHost = (req.headers?.['x-forwarded-host'] || '').split(',')[0].trim();
  const host = forwardedHost || (req.headers?.host || '').trim();
  if (host) {
    const forwardedProto = (req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim();
    const proto = forwardedProto || req.protocol || (isLocalUrl(`http://${host}`) ? 'http' : 'https');
    return sanitizeBaseUrl(`${proto}://${host}`);
  }
  return '';
}

function resolveFrontendUrl({ req = null, overrideUrl = '' } = {}) {
  const envCandidates = [
    sanitizeBaseUrl(overrideUrl),
    sanitizeBaseUrl(process.env.FRONTEND_URL),
    sanitizeBaseUrl(process.env.EMPLOYEE_PORTAL_URL),
    sanitizeBaseUrl(process.env.FRONTEND_BASE_URL),
  ].filter(Boolean);

  const renderUrl = sanitizeBaseUrl(process.env.RENDER_EXTERNAL_URL);
  const reqOrigin = extractRequestOrigin(req);

  const prodMode = isProductionRuntime() || (Boolean(reqOrigin) && !isLocalUrl(reqOrigin));

  // If a real non-local portal/frontend URL is explicitly configured (e.g. EMPLOYEE_PORTAL_URL=https://attendaceflow.onrender.com),
  // prefer it ahead of localhost fallbacks even during local testing, and always require non-local in production.
  const nonLocalCandidates = [...envCandidates, renderUrl, reqOrigin].filter(
    (u) => Boolean(u) && !isLocalUrl(u)
  );

  if (prodMode) {
    if (nonLocalCandidates.length > 0) {
      return nonLocalCandidates[0];
    }
    throw new Error(
      'Production FRONTEND_URL is not configured. Refusing to generate localhost activation link in production.'
    );
  }

  // Local development mode: prefer configured non-local deployed portal URL if set, else local env / request origin
  if (nonLocalCandidates.length > 0) {
    return nonLocalCandidates[0];
  }
  const localCandidates = [...envCandidates, reqOrigin, 'http://localhost:5173'].filter(Boolean);
  return localCandidates[0];
}

function buildActivationUrl({ req = null, portalUrl = '', activationToken } = {}) {
  if (!activationToken) {
    throw new Error('Activation token is required to build activation URL.');
  }
  const base = resolveFrontendUrl({ req, overrideUrl: portalUrl });
  return `${base}/activate-account?token=${encodeURIComponent(String(activationToken).trim())}`;
}

module.exports = {
  sanitizeBaseUrl,
  isLocalUrl,
  isProductionRuntime,
  extractRequestOrigin,
  resolveFrontendUrl,
  buildActivationUrl,
};
