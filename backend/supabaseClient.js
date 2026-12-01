const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const path = require('path');

// Auto-load local .env if not loaded yet
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  try {
    const envContent = fs.readFileSync(envPath, 'utf8');
    envContent.split('\n').forEach((line) => {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#')) {
        const idx = trimmed.indexOf('=');
        if (idx !== -1) {
          const key = trimmed.slice(0, idx).trim();
          const val = trimmed.slice(idx + 1).trim().replace(/(^['"]|['"]$)/g, '');
          if (!process.env[key] && val) {
            process.env[key] = val;
          }
        }
      }
    });
  } catch (_) {}
}

class SupabaseClientManager {
  constructor() {
    this.client = null;
    this.init();
  }

  init() {
    const url = process.env.SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (url && serviceRoleKey && !url.includes('your-project-id') && !serviceRoleKey.includes('your-service-role-key')) {
      try {
        this.client = createClient(url, serviceRoleKey, {
          auth: {
            persistSession: false,
            autoRefreshToken: false,
          },
        });
        console.log('[SupabaseClientManager] Successfully initialized Supabase Service Role client.');
      } catch (err) {
        console.error('[SupabaseClientManager] Error initializing Supabase client:', err.message);
        this.client = null;
      }
    } else {
      this.client = null;
    }
  }

  isConfigured() {
    return Boolean(
      process.env.SUPABASE_URL &&
      process.env.SUPABASE_SERVICE_ROLE_KEY &&
      !process.env.SUPABASE_URL.includes('your-project-id') &&
      !process.env.SUPABASE_SERVICE_ROLE_KEY.includes('your-service-role-key') &&
      this.client
    );
  }

  getClient() {
    if (!this.client && process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
      this.init();
    }
    return this.client;
  }

  getDiagnostics() {
    const hasUrl = Boolean(process.env.SUPABASE_URL);
    const hasKey = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
    const isMockOrPlaceholder =
      (process.env.SUPABASE_URL || '').includes('your-project-id') ||
      (process.env.SUPABASE_SERVICE_ROLE_KEY || '').includes('your-service-role-key');

    let maskedUrl = null;
    if (hasUrl) {
      try {
        const u = new URL(process.env.SUPABASE_URL);
        maskedUrl = `${u.protocol}//${u.hostname}`;
      } catch (_) {
        maskedUrl = 'configured (invalid URL format)';
      }
    }

    return {
      configured: this.isConfigured(),
      hasUrl,
      maskedUrl,
      hasServiceRoleKey: hasKey,
      keyLength: process.env.SUPABASE_SERVICE_ROLE_KEY ? process.env.SUPABASE_SERVICE_ROLE_KEY.length : 0,
      isPlaceholder: isMockOrPlaceholder,
      clientReady: Boolean(this.client),
    };
  }
}

const supabaseClientManager = new SupabaseClientManager();

module.exports = supabaseClientManager;
