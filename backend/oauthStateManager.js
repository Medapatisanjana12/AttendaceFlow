const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const STATE_STORE_FILE = IS_SERVERLESS
  ? path.join(os.tmpdir(), '.oauth_state_store.json')
  : path.join(__dirname, '.oauth_state_store.json');
const CREDENTIALS_FILE = IS_SERVERLESS
  ? path.join(os.tmpdir(), '.credentials.json')
  : path.join(__dirname, '.credentials.json');
const ENV_FILE = path.join(__dirname, '.env');
const STATE_TTL_MS = 15 * 60 * 1000; // 15 minutes TTL

class OAuthStateManager {
  constructor() {
    this.sessionSecret = null;
    this.activeStates = new Map(); // stateId -> { id, createdAt, expiresAt, ip, metadata }
    this.consumedStates = new Map(); // stateId -> { consumedAt, expiresAt }
    this.initSecret();
    this.loadStore();
  }

  /**
   * Initializes or loads a consistent, persistent server session secret.
   * Stored in process.env, .credentials.json, and .env to survive restarts.
   */
  initSecret() {
    if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16) {
      this.sessionSecret = process.env.SESSION_SECRET.trim();
      return this.sessionSecret;
    }

    // Try reading from .credentials.json
    try {
      if (fs.existsSync(CREDENTIALS_FILE)) {
        const raw = fs.readFileSync(CREDENTIALS_FILE, 'utf8');
        const creds = JSON.parse(raw);
        if (creds.SESSION_SECRET && creds.SESSION_SECRET.trim().length >= 16) {
          this.sessionSecret = creds.SESSION_SECRET.trim();
          process.env.SESSION_SECRET = this.sessionSecret;
          return this.sessionSecret;
        }
      }
    } catch (_) {}

    // Try reading from .env
    try {
      if (fs.existsSync(ENV_FILE)) {
        const envContent = fs.readFileSync(ENV_FILE, 'utf8');
        const match = envContent.match(/^SESSION_SECRET\s*=\s*['"]?([a-zA-Z0-9_\-]+)['"]?/m);
        if (match && match[1] && match[1].length >= 16) {
          this.sessionSecret = match[1].trim();
          process.env.SESSION_SECRET = this.sessionSecret;
          return this.sessionSecret;
        }
      }
    } catch (_) {}

    // Generate a new secure 256-bit random hex secret
    const generated = crypto.randomBytes(32).toString('hex');
    this.sessionSecret = generated;
    process.env.SESSION_SECRET = generated;

    // Persist into .credentials.json
    try {
      let existingCreds = {};
      if (fs.existsSync(CREDENTIALS_FILE)) {
        try {
          existingCreds = JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf8'));
        } catch (_) {}
      }
      existingCreds.SESSION_SECRET = generated;
      fs.writeFileSync(CREDENTIALS_FILE, JSON.stringify(existingCreds, null, 2), 'utf8');
    } catch (err) {
      console.warn('[OAuthStateManager] Failed to persist SESSION_SECRET to .credentials.json:', err.message);
    }

    // Persist into .env
    try {
      let envContent = '';
      if (fs.existsSync(ENV_FILE)) {
        envContent = fs.readFileSync(ENV_FILE, 'utf8');
      }
      if (!envContent.includes('SESSION_SECRET=')) {
        envContent += (envContent.endsWith('\n') || !envContent ? '' : '\n') + `SESSION_SECRET=${generated}\n`;
        fs.writeFileSync(ENV_FILE, envContent, 'utf8');
      }
    } catch (err) {
      console.warn('[OAuthStateManager] Failed to persist SESSION_SECRET to .env:', err.message);
    }

    return this.sessionSecret;
  }

  loadStore() {
    try {
      if (fs.existsSync(STATE_STORE_FILE)) {
        const raw = fs.readFileSync(STATE_STORE_FILE, 'utf8');
        const data = JSON.parse(raw);
        const now = Date.now();

        if (data.activeStates && typeof data.activeStates === 'object') {
          for (const [id, entry] of Object.entries(data.activeStates)) {
            if (entry && entry.expiresAt > now) {
              this.activeStates.set(id, entry);
            }
          }
        }

        if (data.consumedStates && typeof data.consumedStates === 'object') {
          for (const [id, entry] of Object.entries(data.consumedStates)) {
            if (entry && entry.expiresAt > now) {
              this.consumedStates.set(id, entry);
            }
          }
        }
      }
    } catch (err) {
      console.warn('[OAuthStateManager] Could not load state store from disk:', err.message);
    }
  }

  saveStore() {
    try {
      const now = Date.now();
      const activeObj = {};
      for (const [id, entry] of this.activeStates.entries()) {
        if (entry.expiresAt > now) {
          activeObj[id] = entry;
        } else {
          this.activeStates.delete(id);
        }
      }

      const consumedObj = {};
      for (const [id, entry] of this.consumedStates.entries()) {
        if (entry.expiresAt > now) {
          consumedObj[id] = entry;
        } else {
          this.consumedStates.delete(id);
        }
      }

      fs.writeFileSync(
        STATE_STORE_FILE,
        JSON.stringify({ activeStates: activeObj, consumedStates: consumedObj, updatedAt: new Date().toISOString() }, null, 2),
        'utf8'
      );
    } catch (err) {
      console.warn('[OAuthStateManager] Failed to save state store to disk:', err.message);
    }
  }

  /**
   * Helper to determine whether request is running on local development.
   */
  isLocalRequest(req) {
    if (!req) return true;
    const host = req.get ? req.get('host') : req.headers?.host || '';
    return host.includes('localhost') || host.includes('127.0.0.1') || req.hostname === 'localhost' || req.hostname === '127.0.0.1';
  }

  /**
   * Generates a cryptographically signed OAuth state token.
   * Sets an HttpOnly, SameSite=Lax cookie on the client response.
   */
  createState(req = null, res = null, metadata = {}) {
    this.initSecret();
    const stateId = crypto.randomBytes(16).toString('hex');
    const timestamp = Date.now();
    const nonce = crypto.randomBytes(8).toString('hex');
    const rawPayload = `${stateId}.${timestamp}.${nonce}`;

    const signature = crypto
      .createHmac('sha256', this.sessionSecret)
      .update(rawPayload)
      .digest('base64url');

    const fullState = `${rawPayload}.${signature}`;

    const entry = {
      id: stateId,
      createdAt: timestamp,
      expiresAt: timestamp + STATE_TTL_MS,
      ip: req?.ip || req?.headers?.['x-forwarded-for'] || '127.0.0.1',
      metadata,
    };

    this.activeStates.set(stateId, entry);
    this.saveStore();

    if (res && typeof res.cookie === 'function') {
      const isProd = process.env.NODE_ENV === 'production';
      const isLocal = this.isLocalRequest(req);

      // SameSite=Lax is required for Google OAuth cross-site top-level GET navigation
      res.cookie('workly_oauth_state', stateId, {
        httpOnly: true,
        secure: isProd && !isLocal,
        sameSite: 'lax',
        maxAge: STATE_TTL_MS,
        path: '/',
      });
    }

    return {
      state: fullState,
      stateId,
      expiresAt: entry.expiresAt,
    };
  }

  /**
   * Validates the state parameter returned by Google.
   * Compares HMAC signature, checks expiry, checks replay in consumed states,
   * validates against server-side persistent store, and compares with session cookie.
   */
  validateState(returnedState, req = null, res = null) {
    this.initSecret();
    this.loadStore();

    if (!returnedState || typeof returnedState !== 'string') {
      return {
        valid: false,
        code: 'STATE_MISSING',
        error: 'Missing OAuth state parameter. Please start authorization from /api/google-drive/auth.',
      };
    }

    const parts = returnedState.trim().split('.');
    if (parts.length !== 4) {
      return {
        valid: false,
        code: 'STATE_MALFORMED',
        error: 'Malformed OAuth state parameter format.',
      };
    }

    const [stateId, tsStr, nonce, returnedSig] = parts;
    const rawPayload = `${stateId}.${tsStr}.${nonce}`;

    // 1. Verify HMAC Signature (Prevents CSRF and tampering)
    const expectedSig = crypto
      .createHmac('sha256', this.sessionSecret)
      .update(rawPayload)
      .digest('base64url');

    const expectedBuf = Buffer.from(expectedSig);
    const returnedBuf = Buffer.from(returnedSig);

    if (expectedBuf.length !== returnedBuf.length || !crypto.timingSafeEqual(expectedBuf, returnedBuf)) {
      return {
        valid: false,
        code: 'STATE_SIGNATURE_MISMATCH',
        error: 'OAuth state signature verification failed. Potential CSRF or unauthorized request detected.',
      };
    }

    // 2. Check Expiry
    const timestamp = parseInt(tsStr, 10);
    const now = Date.now();
    if (isNaN(timestamp) || now - timestamp > STATE_TTL_MS) {
      return {
        valid: false,
        code: 'STATE_EXPIRED',
        error: 'OAuth authorization request has expired (valid for 15 minutes). Please initiate authorization again.',
      };
    }
    if (timestamp > now + 60 * 1000) {
      return {
        valid: false,
        code: 'STATE_FUTURE_TIMESTAMP',
        error: 'OAuth state timestamp is invalid.',
      };
    }

    // 3. Replay Protection: Check if state was already consumed
    if (this.consumedStates.has(stateId)) {
      return {
        valid: false,
        code: 'STATE_REPLAY_DETECTED',
        error: 'This authorization attempt has already been completed or consumed. Replay attack prevented.',
      };
    }

    // 4. Server-Side State Registry Check (with cookie-bound HMAC verification across serverless containers)
    const activeEntry = this.activeStates.get(stateId);
    const cookieStateId = req?.cookies?.workly_oauth_state;

    if (!activeEntry) {
      const canUseStatelessCookie = IS_SERVERLESS && Boolean(cookieStateId) && cookieStateId === stateId;
      if (!canUseStatelessCookie) {
        return {
          valid: false,
          code: 'STATE_NOT_FOUND',
          error: 'State token is unknown or was already consumed. Please start authorization from /api/google-drive/auth.',
        };
      }
    }

    // 5. Browser Session Cookie Validation (Defense in Depth)
    if (cookieStateId && cookieStateId !== stateId) {
      console.warn(`[OAuthStateManager] Cookie state (${cookieStateId}) does not match query state (${stateId}).`);
      return {
        valid: false,
        code: 'SESSION_STATE_MISMATCH',
        error: 'OAuth state does not match the active browser session. Potential session mismatch.',
      };
    }

    // 6. Consume State (Strict Single-Use)
    this.activeStates.delete(stateId);
    this.consumedStates.set(stateId, {
      consumedAt: now,
      expiresAt: timestamp + STATE_TTL_MS,
    });
    this.saveStore();

    // 7. Clear the session cookie
    if (res && typeof res.clearCookie === 'function') {
      res.clearCookie('workly_oauth_state', { path: '/' });
    }

    return {
      valid: true,
      stateId,
      metadata: activeEntry?.metadata || {},
    };
  }

  getDiagnostics() {
    this.loadStore();
    return {
      hasSecret: Boolean(this.sessionSecret),
      secretLength: this.sessionSecret ? this.sessionSecret.length : 0,
      activeStatesCount: this.activeStates.size,
      consumedStatesCount: this.consumedStates.size,
      ttlMinutes: STATE_TTL_MS / 60000,
    };
  }
}

const oauthStateManager = new OAuthStateManager();

module.exports = oauthStateManager;
