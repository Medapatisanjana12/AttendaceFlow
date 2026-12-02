function normalizeConfiguredUrl(raw) {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (import.meta.env.PROD) {
    try {
      const { hostname } = new URL(trimmed);
      const host = hostname.toLowerCase();
      if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host === '[::1]') {
        return '';
      }
    } catch {
      return '';
    }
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
  (import.meta.env.PROD ? window.location.origin : 'http://localhost:5000');

export const API_BASE_URL = `${BACKEND_URL}/api`;
