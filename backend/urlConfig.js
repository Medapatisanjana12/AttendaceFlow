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
    Boolean(sanitizeBaseUrl(process.env.RENDER_EXTERNAL_URL)) ||
    String(process.env.VERCEL || '') === '1' ||
    ['production', 'preview'].includes(String(process.env.VERCEL_ENV || '').toLowerCase()) ||
    Boolean((process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || '').trim())
  );
}

function normalizeHostEnvUrl(rawHost) {
  const host = String(rawHost || '').trim();
  if (!host) return '';
  if (host.startsWith('http://') || host.startsWith('https://')) {
    return sanitizeBaseUrl(host);
  }
  return sanitizeBaseUrl(`https://${host}`);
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
    } catch (_) { }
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

// function resolveFrontendUrl({ req = null, overrideUrl = '' } = {}) {
//   const envCandidates = [
//     sanitizeBaseUrl(overrideUrl),
//     sanitizeBaseUrl(process.env.FRONTEND_URL),
//     sanitizeBaseUrl(process.env.EMPLOYEE_PORTAL_URL),
//     sanitizeBaseUrl(process.env.FRONTEND_BASE_URL),
//   ].filter(Boolean);

//   const vercelProdUrl = normalizeHostEnvUrl(process.env.VERCEL_PROJECT_PRODUCTION_URL);
//   const vercelUrl = normalizeHostEnvUrl(process.env.VERCEL_URL);
//   const renderUrl = sanitizeBaseUrl(process.env.RENDER_EXTERNAL_URL);
//   const reqOrigin = extractRequestOrigin(req);

//   const prodMode = isProductionRuntime() || (Boolean(reqOrigin) && !isLocalUrl(reqOrigin));

//   // If a real non-local portal/frontend URL is explicitly configured (e.g. FRONTEND_URL=https://your-app.vercel.app),
//   // prefer it ahead of platform-injected URLs, and always require non-local in production.
//   const nonLocalCandidates = [...envCandidates, vercelProdUrl, vercelUrl, renderUrl, reqOrigin].filter(
//     (u) => Boolean(u) && !isLocalUrl(u)
//   );

//   if (prodMode) {
//     if (nonLocalCandidates.length > 0) {
//       return nonLocalCandidates[0];
//     }
//     throw new Error(
//       'Production FRONTEND_URL is not configured. Refusing to generate localhost activation link in production.'
//     );
//   }

//   // Local development mode: prefer configured non-local deployed portal URL if set, else local env / request origin
//   if (nonLocalCandidates.length > 0) {
//     return nonLocalCandidates[0];
//   }
//   const localCandidates = [...envCandidates, reqOrigin, 'http://localhost:5173'].filter(Boolean);
//   return localCandidates[0];
// }

function resolveFrontendUrl({ req = null, overrideUrl = '' } = {}) {
  const envCandidates = [
    overrideUrl,
    process.env.FRONTEND_URL,
    process.env.EMPLOYEE_PORTAL_URL,
    process.env.FRONTEND_BASE_URL,
  ].map(sanitizeBaseUrl).filter(Boolean);

  const vercelProdUrl = normalizeHostEnvUrl(
    process.env.VERCEL_PROJECT_PRODUCTION_URL
  );

  const vercelUrl = normalizeHostEnvUrl(process.env.VERCEL_URL);
  const renderUrl = sanitizeBaseUrl(process.env.RENDER_EXTERNAL_URL);
  const reqOrigin = extractRequestOrigin(req);

  const prodMode = isProductionRuntime() ||
    (Boolean(reqOrigin) && !isLocalUrl(reqOrigin));

  const isPreview = String(process.env.VERCEL_ENV || '').toLowerCase() === 'preview';

  if (prodMode) {
    const productionCandidates = [
      ...envCandidates,
      ...(isPreview ? [reqOrigin, vercelUrl, vercelProdUrl] : [vercelProdUrl, vercelUrl]),
      renderUrl,
      reqOrigin,
    ].filter(Boolean);

    const productionUrl = productionCandidates.find(
      (url) => !isLocalUrl(url)
    );

    if (productionUrl) return productionUrl;

    throw new Error(
      'Production FRONTEND_URL is not configured. Refusing to generate localhost activation link.'
    );
  }

  // LOCAL DEVELOPMENT:
  // Prefer explicitly configured local frontend URLs.
  const localEnvUrl = envCandidates.find(isLocalUrl);

  if (localEnvUrl) return localEnvUrl;

  // Otherwise use the local request origin.
  if (reqOrigin && isLocalUrl(reqOrigin)) {
    return reqOrigin;
  }

  // Local fallback.
  return 'http://localhost:5173';
}


function buildActivationUrl({ req = null, portalUrl = '', activationToken } = {}) {
  if (!activationToken) {
    throw new Error('Activation token is required to build activation URL.');
  }
  const base = resolveFrontendUrl({ req, overrideUrl: portalUrl });
  return `${base}/activate-account?token=${encodeURIComponent(String(activationToken).trim())}`;
}

function buildPasswordResetUrl({ req = null, portalUrl = '', resetToken } = {}) {
  if (!resetToken) {
    throw new Error('Reset token is required to build password reset URL.');
  }
  const base = resolveFrontendUrl({ req, overrideUrl: portalUrl });
  return `${base}/reset-password?token=${encodeURIComponent(String(resetToken).trim())}`;
}

module.exports = {
  sanitizeBaseUrl,
  isLocalUrl,
  isProductionRuntime,
  extractRequestOrigin,
  resolveFrontendUrl,
  buildActivationUrl,
  buildPasswordResetUrl,
};
