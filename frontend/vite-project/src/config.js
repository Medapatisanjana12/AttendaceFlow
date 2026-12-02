function isLocalUrl(raw) {
  try {
    const { hostname } = new URL(raw);
    const host = hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

const isVercelDevRouter =
  typeof window !== 'undefined' &&
  Boolean(window.location?.port) &&
  window.location.port !== '5173';

function normalizeConfiguredUrl(raw) {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (import.meta.env.PROD && isLocalUrl(trimmed)) {
    return '';
  }
  if (!import.meta.env.PROD && isVercelDevRouter && isLocalUrl(trimmed)) {
    return '';
  }
  return trimmed;
}

const rawBackendUrl = normalizeConfiguredUrl(import.meta.env.VITE_BACKEND_URL);
const rawApiUrl = normalizeConfiguredUrl(
  import.meta.env.VITE_API_URL ? import.meta.env.VITE_API_URL.replace(/\/api\/?$/, '') : ''
);

export const BACKEND_URL =
  rawBackendUrl ||
  rawApiUrl ||
  (import.meta.env.PROD || isVercelDevRouter ? window.location.origin : 'http://localhost:5000');

export const API_BASE_URL = `${BACKEND_URL}/api`;
