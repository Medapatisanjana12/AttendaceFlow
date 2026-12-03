const { Resend } = require('resend');
const nodemailer = require('nodemailer');
const { resolveFrontendUrl, buildActivationUrl, buildPasswordResetUrl } = require('./urlConfig');

class EmailService {
  constructor() {
    this.resendClient = null;
    this.transporter = null;
    this.initClients();
  }

  _cleanEnv(value) {
    return String(value ?? '')
      .trim()
      .replace(/^(['"])(.*)\1$/, '$2')
      .trim();
  }

  _maskEmail(email) {
    const clean = this._cleanEnv(email);
    const at = clean.indexOf('@');
    if (at <= 1) return clean ? '***' : '';
    return `${clean.slice(0, 2)}***${clean.slice(at)}`;
  }

  initClients() {
    // 1. Initialize Resend Client (optional fallback for transactional reset emails)
    const resendApiKey = this._cleanEnv(process.env.RESEND_API_KEY);
    if (resendApiKey && !resendApiKey.includes('your_') && !resendApiKey.includes('placeholder')) {
      try {
        this.resendClient = new Resend(resendApiKey);
        console.log('[EmailService] Resend SDK client successfully initialized.');
      } catch (err) {
        console.error('[EmailService] Failed to initialize Resend client:', err.message);
        this.resendClient = null;
      }
    } else {
      this.resendClient = null;
    }

    // 2. Initialize Gmail SMTP Transporter via Nodemailer (Host: smtp.gmail.com, Port: 465, Secure: true)
    const smtpCfg = this.getSmtpConfig();
    if (smtpCfg.warnings.length > 0) {
      smtpCfg.warnings.forEach((warning) => console.warn(`[EmailService] Config warning: ${warning}`));
    }
    if (smtpCfg.configured) {
      try {
        this.transporter = this._createSmtpTransport(smtpCfg);
        this._lastSmtpSig = this._getSmtpSignature(smtpCfg);
        console.log(
          `[EmailService] Gmail SMTP transporter ready (${smtpCfg.host}:${smtpCfg.port}, secure=${smtpCfg.secure}, user=${this._maskEmail(smtpCfg.user)}, family=4)`
        );
      } catch (err) {
        console.error('[EmailService] Failed to initialize Gmail SMTP transporter:', this.sanitizeError(err));
        this.transporter = null;
        this._lastSmtpSig = null;
      }
    } else {
      this.transporter = null;
      this._lastSmtpSig = null;
    }

    if (!this.transporter && !this.resendClient) {
      console.warn('[EmailService] Email delivery not configured. Set SMTP_USER and SMTP_APP_PASSWORD in environment variables.');
    }
  }

  _getSmtpSignature(cfg) {
    return `${cfg.host}|${cfg.port}|${cfg.secure}|${cfg.user}|${cfg.pass.length}`;
  }

  getSmtpConfig() {
    const rawHost = process.env.SMTP_HOST;
    const host = this._cleanEnv(rawHost) || 'smtp.gmail.com';
    const port = parseInt(this._cleanEnv(process.env.SMTP_PORT) || '465', 10) || 465;
    const secureEnv = this._cleanEnv(process.env.SMTP_SECURE).toLowerCase();
    // Port 465 requires implicit TLS (secure=true); port 587 uses STARTTLS (secure=false)
    const secure = port === 465 ? true : port === 587 ? false : secureEnv === 'true';

    const rawUser = String(process.env.SMTP_USER ?? '');
    const rawAppPass = String(process.env.SMTP_APP_PASSWORD ?? '');
    const user = this._cleanEnv(rawUser);
    const cleanedAppPass = this._cleanEnv(rawAppPass);
    const pass = cleanedAppPass.replace(/\s+/g, '');
    const fromName = this._cleanEnv(process.env.EMAIL_FROM_NAME) || 'AIMV Tech HR Team';

    const warnings = [];
    if (host.toLowerCase() !== 'smtp.gmail.com') {
      warnings.push(`SMTP_HOST is "${host}" instead of "smtp.gmail.com".`);
    }
    if (port === 465 && secureEnv === 'false') {
      warnings.push('SMTP_PORT=465 requires implicit TLS; overriding secure to true.');
    }
    if (port === 587 && secureEnv === 'true') {
      warnings.push('SMTP_PORT=587 requires STARTTLS; overriding secure to false.');
    }
    if (rawUser && rawUser !== rawUser.trim()) {
      warnings.push('SMTP_USER contains leading or trailing whitespace; trimmed automatically.');
    }
    if (rawAppPass && (rawAppPass !== rawAppPass.trim() || /\s/.test(cleanedAppPass))) {
      warnings.push('SMTP_APP_PASSWORD contains whitespace; stripped automatically.');
    }

    const unusedLegacyVars = [
      'SMTP_PASSWORD',
      'SMTP_PASS',
      'EMAIL_PASSWORD',
      'EMAIL_USERNAME',
      'GMAIL_USER',
      'GMAIL_APP_PASSWORD',
    ].filter((name) => Boolean(this._cleanEnv(process.env[name])));
    if (unusedLegacyVars.length > 0) {
      warnings.push(
        `Ignored alternative env var(s): ${unusedLegacyVars.join(', ')}. Configure SMTP_USER and SMTP_APP_PASSWORD instead.`
      );
    }

    const isPlaceholderUser = !user || /your_|your-|placeholder|example\.com/i.test(user);
    const isPlaceholderPass = !pass || /your_|your-|placeholder|changeme/i.test(pass);
    const isGmailHost = host.toLowerCase() === 'smtp.gmail.com';
    const appPasswordFormatValid = /^[a-zA-Z0-9]{16}$/.test(pass);

    if (isGmailHost && pass && !isPlaceholderPass && !appPasswordFormatValid) {
      warnings.push(
        'SMTP_APP_PASSWORD does not match Google\'s 16-character App Password format. Ensure you are NOT using your normal Gmail account password.'
      );
    }

    const configured = Boolean(host && !isPlaceholderUser && !isPlaceholderPass);

    return {
      host,
      port,
      secure,
      user,
      pass,
      fromName,
      configured,
      appPasswordFormatValid,
      passLength: pass.length,
      warnings,
    };
  }

  _createSmtpTransport(cfg, overrides = {}) {
    const port = overrides.port ?? cfg.port;
    const secure = overrides.secure ?? (port === 465 ? true : port === 587 ? false : cfg.secure);
    return nodemailer.createTransport({
      host: cfg.host,
      port,
      secure,
      pool: false,
      requireTLS: overrides.requireTLS ?? (!secure && port === 587),
      family: 4, // Force IPv4 DNS resolution to avoid Node 20 IPv6 blackhole timeouts
      auth: {
        user: cfg.user,
        pass: cfg.pass,
      },
      tls: {
        servername: cfg.host,
      },
      dnsTimeout: 5000,
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 12000,
    });
  }

  getSmtpTransporter() {
    const cfg = this.getSmtpConfig();
    if (!cfg.configured) return null;
    const sig = this._getSmtpSignature(cfg);
    if (!this.transporter || this._lastSmtpSig !== sig) {
      this.transporter = this._createSmtpTransport(cfg);
      this._lastSmtpSig = sig;
    }
    return { transporter: this.transporter, config: cfg };
  }

  sanitizeError(err) {
    let msg = String(err?.message || err || 'Unknown SMTP error');
    const secretEnvNames = [
      'SMTP_APP_PASSWORD',
      'SMTP_PASSWORD',
      'SMTP_PASS',
      'EMAIL_PASSWORD',
      'GMAIL_APP_PASSWORD',
      'RESEND_API_KEY',
    ];
    for (const envName of secretEnvNames) {
      const raw = String(process.env[envName] || '');
      const cleaned = this._cleanEnv(raw);
      const compact = cleaned.replace(/\s+/g, '');
      for (const candidate of [raw, cleaned, compact]) {
        if (candidate) {
          msg = msg.split(candidate).join('***');
        }
      }
    }

    for (const userEnvName of ['SMTP_USER', 'EMAIL_USERNAME', 'GMAIL_USER']) {
      const cleanedUser = this._cleanEnv(process.env[userEnvName]);
      if (cleanedUser && msg.includes(cleanedUser)) {
        msg = msg.split(cleanedUser).join(`[${userEnvName}]`);
      }
    }

    const smtpUser = this._cleanEnv(process.env.SMTP_USER);
    const smtpPass = this._cleanEnv(process.env.SMTP_APP_PASSWORD).replace(/\s+/g, '');
    if (smtpUser && smtpPass) {
      const b64Plain = Buffer.from(`\u0000${smtpUser}\u0000${smtpPass}`).toString('base64');
      const b64Pass = Buffer.from(smtpPass).toString('base64');
      msg = msg.split(b64Plain).join('***').split(b64Pass).join('***');
    }
    return msg;
  }

  _isConnectionFailure(err) {
    const code = String(err?.code || '').toUpperCase();
    const msg = String(err?.message || '').toLowerCase();
    return (
      ['ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH', 'ESOCKET', 'EDNS'].includes(code) ||
      msg.includes('timeout') ||
      msg.includes('timed out')
    );
  }

  _isAuthFailure(err) {
    const code = String(err?.code || '').toUpperCase();
    const responseCode = Number(err?.responseCode || 0);
    const msg = String(err?.message || '');
    return (
      code === 'EAUTH' ||
      responseCode === 535 ||
      /535[- ]5\.7\.8|Username and Password not accepted|Invalid login/i.test(msg)
    );
  }

  _formatSmtpFailure(err, cfg = this.getSmtpConfig()) {
    const safeError = this.sanitizeError(err);
    const isTimeout = this._isConnectionFailure(err);
    const isAuthFailure = this._isAuthFailure(err);
    const isRenderFreeEnv = Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_URL);

    let userMessage = safeError;
    let troubleshooting = null;

    if (isAuthFailure) {
      userMessage =
        'Gmail SMTP authentication failed (535-5.7.8 Username and Password not accepted). Generate a fresh 16-character Google App Password (with 2-Step Verification enabled) and update SMTP_USER and SMTP_APP_PASSWORD in your backend hosting environment variables.';
      troubleshooting =
        'Cause: Gmail rejected SMTP_USER / SMTP_APP_PASSWORD. Ensure 2-Step Verification is ON, do NOT use your normal Gmail password, paste the 16-character App Password without quotes/typos into SMTP_APP_PASSWORD, and redeploy your backend host (e.g., Vercel Environment Variables).';
    } else if (isTimeout && isRenderFreeEnv) {
      userMessage =
        'Gmail SMTP connection timed out on ports 465 and 587. Render Free Tier blocks outbound SMTP ports (25, 465, 587).';
    } else if (isTimeout) {
      userMessage = `Gmail SMTP connection timed out (${safeError}). Check network firewall rules for ports 465/587.`;
    }

    return {
      safeError,
      isTimeout,
      isAuthFailure,
      errorCode: err?.code || null,
      responseCode: err?.responseCode || null,
      command: err?.command || null,
      userMessage,
      troubleshooting,
      host: cfg?.host || 'smtp.gmail.com',
      port: cfg?.port || 465,
      secure: Boolean(cfg?.secure),
    };
  }

  async verifySmtpConnection() {
    const smtp = this.getSmtpTransporter();
    const cfg = this.getSmtpConfig();

    if (!smtp) {
      console.warn('[EmailService] SMTP verify skipped: SMTP_USER or SMTP_APP_PASSWORD is missing or placeholder.');
      return {
        configured: false,
        verified: false,
        host: cfg.host,
        port: cfg.port,
        secure: cfg.secure,
        userMasked: this._maskEmail(cfg.user),
        authFailure: false,
        connectionFailure: false,
        warnings: cfg.warnings,
        error: 'Gmail SMTP is not configured. Set SMTP_USER and SMTP_APP_PASSWORD in backend environment variables.',
      };
    }

    const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
    const transport = isServerless ? this._createSmtpTransport(smtp.config) : smtp.transporter;
    try {
      await transport.verify();
      console.log(
        `[EmailService] Gmail SMTP connection verified (${smtp.config.host}:${smtp.config.port}, secure=${smtp.config.secure}, user=${this._maskEmail(smtp.config.user)})`
      );
      return {
        configured: true,
        verified: true,
        host: smtp.config.host,
        port: smtp.config.port,
        secure: smtp.config.secure,
        userMasked: this._maskEmail(smtp.config.user),
        appPasswordFormatValid: smtp.config.appPasswordFormatValid,
        authFailure: false,
        connectionFailure: false,
        warnings: smtp.config.warnings,
        error: null,
      };
    } catch (err) {
      const formatted = this._formatSmtpFailure(err, smtp.config);
      console.error(
        `[EmailService] Gmail SMTP verify failed (${smtp.config.host}:${smtp.config.port}, secure=${smtp.config.secure}, user=${this._maskEmail(smtp.config.user)}, code=${formatted.errorCode || 'N/A'}, responseCode=${formatted.responseCode || 'N/A'}):`,
        formatted.safeError
      );
      if (formatted.troubleshooting) {
        console.error(`[EmailService] ${formatted.troubleshooting}`);
      }
      return {
        configured: true,
        verified: false,
        host: smtp.config.host,
        port: smtp.config.port,
        secure: smtp.config.secure,
        userMasked: this._maskEmail(smtp.config.user),
        appPasswordFormatValid: smtp.config.appPasswordFormatValid,
        authFailure: formatted.isAuthFailure,
        connectionFailure: formatted.isTimeout,
        errorCode: formatted.errorCode,
        responseCode: formatted.responseCode,
        warnings: smtp.config.warnings,
        error: formatted.userMessage,
        rawError: formatted.safeError,
      };
    } finally {
      if (isServerless && transport) {
        try {
          transport.close();
        } catch (_) {}
      }
    }
  }

  /**
   * Preserved AIMV Tech responsive HTML activation email design.
   */
  generateAimvActivationHtml({ employeeName, employeeId, employeeEmail, activationUrl, portalUrl }) {
    return `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Welcome to AIMV Tech – Activate Your Employee Account</title>
</head>
<body style="margin: 0; padding: 0; background-color: #F8FAFC; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #0F172A; line-height: 1.6;">
  <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #F8FAFC; padding: 40px 15px;">
    <tr>
      <td align="center">
        <!-- Main Card Container -->
        <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 580px; background-color: #FFFFFF; border-radius: 8px; border: 1px solid #E2E8F0; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
          <!-- Header Bar -->
          <tr>
            <td style="background-color: #0F172A; padding: 24px 32px; text-align: left; border-bottom: 2px solid #38BDF8;">
              <span style="color: #FFFFFF; font-size: 22px; font-weight: 800; letter-spacing: -0.5px;">AIMV <span style="color: #38BDF8;">Tech</span></span>
              <span style="display: block; color: #94A3B8; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; margin-top: 4px;">Employee Management Portal</span>
            </td>
          </tr>

          <!-- Body Content -->
          <tr>
            <td style="padding: 32px 32px 28px 32px;">
              <h2 style="margin: 0 0 16px 0; font-size: 18px; font-weight: 700; color: #0F172A;">Hello ${employeeName},</h2>
              
              <p style="margin: 0 0 14px 0; font-size: 14px; line-height: 1.6; color: #334155;">
                Welcome to <strong>AIMV Tech</strong>!
              </p>
              <p style="margin: 0 0 20px 0; font-size: 14px; line-height: 1.6; color: #334155;">
                Your employee account has been successfully created by our HR team.
              </p>

              <!-- Account Details Box -->
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 6px; margin: 20px 0 24px 0;">
                <tr>
                  <td style="padding: 18px 20px;">
                    <p style="margin: 0 0 10px 0; font-size: 12px; font-weight: 700; color: #64748B; text-transform: uppercase; letter-spacing: 0.5px;">Here are your account details:</p>
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
                      <tr>
                        <td style="padding: 5px 0; font-size: 13px; color: #64748B; font-weight: 600;" width="38%">Employee Name:</td>
                        <td style="padding: 5px 0; font-size: 13px; color: #0F172A; font-weight: 700;">${employeeName}</td>
                      </tr>
                      <tr>
                        <td style="padding: 5px 0; font-size: 13px; color: #64748B; font-weight: 600;">Employee ID:</td>
                        <td style="padding: 5px 0; font-size: 13px; color: #0F172A; font-family: monospace; font-weight: 600;">${employeeId}</td>
                      </tr>
                      <tr>
                        <td style="padding: 5px 0; font-size: 13px; color: #64748B; font-weight: 600;">Registered Email:</td>
                        <td style="padding: 5px 0; font-size: 13px; color: #0F172A; font-family: monospace;">${employeeEmail}</td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <p style="margin: 0 0 20px 0; font-size: 14px; line-height: 1.6; color: #334155;">
                To access your employee account, please activate your account and create your password using the button below.
              </p>

              <!-- Call To Action Button -->
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin: 28px 0 24px 0;">
                <tr>
                  <td align="center">
                    <a href="${activationUrl}" target="_blank" style="background-color: #2563EB; color: #FFFFFF; text-decoration: none; padding: 14px 34px; border-radius: 6px; font-size: 14px; font-weight: 700; display: inline-block; letter-spacing: 0.5px; box-shadow: 0 2px 4px rgba(37, 99, 235, 0.2);">ACTIVATE MY ACCOUNT</a>
                  </td>
                </tr>
              </table>

              <!-- Direct Activation Link Fallback -->
              <p style="margin: 0 0 20px 0; font-size: 12px; color: #64748B; word-break: break-all; line-height: 1.5;">
                <strong>Activation link:</strong><br />
                <a href="${activationUrl}" style="color: #2563EB; text-decoration: underline;">${activationUrl}</a>
              </p>

              <!-- Portal Information -->
              <p style="margin: 0 0 20px 0; font-size: 13px; line-height: 1.6; color: #334155;">
                After activating your account, you can log in to the AIMV Tech Employee Portal.<br />
                <strong>Employee Portal:</strong> <a href="${portalUrl}" style="color: #2563EB; text-decoration: none;">${portalUrl}</a>
              </p>

              <!-- Security Warning Box -->
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #FFFBEB; border-left: 4px solid #F59E0B; border-radius: 4px; margin: 20px 0;">
                <tr>
                  <td style="padding: 12px 16px; font-size: 12px; color: #92400E; line-height: 1.5;">
                    For security reasons, this activation link is valid for a limited period and can only be used once.<br />
                    If you did not expect this email, please contact the HR team.
                  </td>
                </tr>
              </table>

              <!-- Sign-off -->
              <p style="margin: 24px 0 0 0; font-size: 13px; color: #334155; line-height: 1.5;">
                Regards,<br />
                <strong style="color: #0F172A;">AIMV Tech HR Team</strong>
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #F8FAFC; border-top: 1px solid #E2E8F0; padding: 18px 32px; text-align: center; font-size: 11px; color: #94A3B8; line-height: 1.5;">
              &copy; ${new Date().getFullYear()} AIMV Tech. All rights reserved.<br />
              This is an automated administrative notification. Please do not reply directly to this email.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
  }

  generateAimvActivationText({ employeeName, employeeId, employeeEmail, activationUrl, portalUrl }) {
    return `Hello ${employeeName},

Welcome to AIMV Tech!
Your employee account has been successfully created by our HR team.

Here are your account details:
Employee Name: ${employeeName}
Employee ID: ${employeeId}
Registered Email: ${employeeEmail}

To access your employee account, please activate your account and create your password using the button or link below.

[ACTIVATE MY ACCOUNT]
Activation link: ${activationUrl}

After activating your account, you can log in to the AIMV Tech Employee Portal.
Employee Portal: ${portalUrl}

For security reasons, this activation link is valid for a limited period and can only be used once.

If you did not expect this email, please contact the HR team.

Regards,
AIMV Tech HR Team`;
  }

  /**
   * Sends the AIMV Tech employee activation email using Gmail SMTP (Nodemailer).
   */
  async sendActivationEmailViaGmailSmtp({
    employeeName,
    employeeId,
    personalEmail,
    officialEmail,
    username,
    activationToken,
    portalUrl: customPortalUrl,
    activationUrl: customActivationUrl,
    req = null,
  }) {
    if (!personalEmail) {
      throw new Error('Personal email address is required to deliver the employee account activation link.');
    }

    const smtp = this.getSmtpTransporter();
    if (!smtp) {
      throw new Error('Gmail SMTP is not configured. Please set SMTP_USER and SMTP_APP_PASSWORD in environment variables.');
    }

    const portalUrl = resolveFrontendUrl({ req, overrideUrl: customPortalUrl });
    const activationUrl =
      customActivationUrl ||
      buildActivationUrl({ req, portalUrl, activationToken });

    const recipient = personalEmail.trim().toLowerCase();
    const resolvedEmpId = employeeId || `EMP-${username || 'NEW'}`;
    const subject = 'Welcome to AIMV Tech – Activate Your Employee Account';
    const html = this.generateAimvActivationHtml({
      employeeName,
      employeeId: resolvedEmpId,
      employeeEmail: officialEmail || recipient,
      activationUrl,
      portalUrl,
    });
    const text = this.generateAimvActivationText({
      employeeName,
      employeeId: resolvedEmpId,
      employeeEmail: officialEmail || recipient,
      activationUrl,
      portalUrl,
    });

    const fromHeader = `"${smtp.config.fromName.replace(/"/g, '')}" <${smtp.config.user}>`;
    const mailPayload = {
      from: fromHeader,
      to: recipient,
      subject,
      html,
      text,
    };

    const attemptSend = async (transport, portLabel) => {
      console.log(`[EmailService] Sending activation email via Gmail SMTP (${smtp.config.host}:${portLabel}) to: ${recipient}`);
      const info = await transport.sendMail(mailPayload);
      const accepted = Array.isArray(info?.accepted) ? info.accepted : [];
      if (accepted.length === 0) {
        throw new Error('SMTP server did not accept the recipient address.');
      }
      return info;
    };

    const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
    const activeTransport = isServerless ? this._createSmtpTransport(smtp.config) : smtp.transporter;

    try {
      let info;
      try {
        info = await attemptSend(activeTransport, smtp.config.port);
      } catch (primaryErr) {
        // Retry once via Gmail STARTTLS port 587 ONLY if primary port timed out/unreachable (never retry auth errors)
        if (this._isConnectionFailure(primaryErr) && smtp.config.port !== 587) {
          console.warn(
            `[EmailService] Primary SMTP port ${smtp.config.port} failed (${primaryErr.code || primaryErr.message}). Trying STARTTLS fallback port 587...`
          );
          const fallbackTransport = this._createSmtpTransport(smtp.config, {
            port: 587,
            secure: false,
            requireTLS: true,
          });
          try {
            info = await attemptSend(fallbackTransport, 587);
          } finally {
            try {
              fallbackTransport.close();
            } catch (_) {}
          }
        } else {
          throw primaryErr;
        }
      }

      const messageId = info?.messageId || null;
      const accepted = Array.isArray(info?.accepted) ? info.accepted : [];
      console.log(`[EmailService] Gmail SMTP delivered activation email to ${recipient}. Message ID: ${messageId || 'N/A'}`);

      return {
        success: true,
        status: 'Accepted',
        provider: 'gmail_smtp',
        messageId,
        rfcMessageId: messageId,
        accepted,
        response: info?.response || '',
        recipient,
        sender: smtp.config.user,
        subject,
        activationUrl,
        portalUrl,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      const formatted = this._formatSmtpFailure(err, smtp.config);

      console.error(
        `[EmailService] Gmail SMTP delivery error for ${recipient} (host=${formatted.host}:${formatted.port}, secure=${formatted.secure}, user=${this._maskEmail(smtp.config.user)}, code=${formatted.errorCode || 'N/A'}, responseCode=${formatted.responseCode || 'N/A'}, command=${formatted.command || 'N/A'}):`,
        formatted.safeError
      );
      if (formatted.troubleshooting) {
        console.error(`[EmailService] ${formatted.troubleshooting}`);
      }

      return {
        success: false,
        status: 'Failed',
        provider: 'gmail_smtp',
        isConnectionTimeout: formatted.isTimeout,
        isAuthFailure: formatted.isAuthFailure,
        errorCode: formatted.errorCode,
        responseCode: formatted.responseCode,
        error: formatted.userMessage,
        recipient,
        sender: smtp.config.user,
        subject,
        activationUrl,
        portalUrl,
        timestamp: new Date().toISOString(),
      };
    } finally {
      if (isServerless && activeTransport) {
        try {
          activeTransport.close();
        } catch (_) {}
      }
    }
  }

  getClient() {
    if (!process.env.RESEND_API_KEY) {
      return null;
    }
    if (!this.resendClient) {
      this.initClients();
    }
    return this.resendClient;
  }

  isConfigured() {
    return Boolean(this.getSmtpConfig().configured);
  }

  getProvider() {
    return this.getSmtpConfig().configured ? 'gmail_smtp' : 'none';
  }

  getFrontendBaseUrl(req = null) {
    return resolveFrontendUrl({ req });
  }

  /**
   * Diagnostic check for Gmail SMTP & optional Resend configuration (never exposes secrets)
   */
  async getDiagnostics({ verify = false } = {}) {
    const smtpCfg = this.getSmtpConfig();
    const resendApiKey = this._cleanEnv(process.env.RESEND_API_KEY);
    const emailFrom = this._cleanEnv(process.env.EMAIL_FROM || process.env.RESEND_FROM);
    let frontendUrl = '';
    try {
      frontendUrl = this.getFrontendBaseUrl();
    } catch (err) {
      frontendUrl = `CONFIGURATION ERROR: ${err.message}`;
    }
    const client = this.getClient();
    const hasResendKey = Boolean(
      resendApiKey &&
      !resendApiKey.includes('your_') &&
      !resendApiKey.includes('placeholder')
    );

    const diagnostics = {
      provider: this.getProvider(),
      smtpConfigured: smtpCfg.configured,
      smtpHost: smtpCfg.host,
      smtpPort: smtpCfg.port,
      smtpSecure: smtpCfg.secure,
      smtpUserMasked: this._maskEmail(smtpCfg.user),
      smtpAppPasswordFormatValid: smtpCfg.appPasswordFormatValid,
      smtpWarnings: smtpCfg.warnings,
      smtpFromName: smtpCfg.fromName,
      smtpVerification: null,
      resendConfigured: hasResendKey,
      hasApiKey: Boolean(resendApiKey),
      maskedApiKey: resendApiKey ? `${resendApiKey.substring(0, 6)}...${resendApiKey.slice(-4)}` : null,
      emailFrom: emailFrom || 'Workly Enterprise <onboarding@resend.dev>',
      frontendUrl,
      isTestDomain: !emailFrom || emailFrom.includes('resend.dev'),
      testingRestrictionWarning: (!emailFrom || emailFrom.includes('resend.dev'))
        ? 'Resend default testing sender (onboarding@resend.dev) can ONLY send emails to the email address registered with your Resend account. To send to arbitrary personal Gmail inboxes, you must verify your custom sending domain in the Resend dashboard (Domains -> Add Domain -> configure SPF/DKIM DNS records).'
        : null,
      domains: null,
      domainError: null,
    };

    if (verify) {
      diagnostics.smtpVerification = await this.verifySmtpConnection();
    }

    if (client && hasResendKey) {
      try {
        const domainList = await client.domains.list();
        if (domainList?.data) {
          diagnostics.domains = domainList.data;
        } else if (domainList?.error) {
          diagnostics.domainError = domainList.error.message;
        }
      } catch (err) {
        diagnostics.domainError = err.message;
      }
    }

    return diagnostics;
  }

  /**
   * Generates a clean, deliverability-optimized transactional HTML email.
   * Built with standard HTML tables, clean contrast, no aggressive CSS gradients,
   * and clean link structures to avoid Gmail spam/phishing filters.
   */
  generateActivationHtml({
    employeeName,
    companyName = 'Workly Enterprise',
    username,
    officialEmail,
    activationLink,
    loginUrl,
    supportEmail,
  }) {
    const portalUrl = loginUrl || this.getFrontendBaseUrl();
    const isLocalhost = portalUrl.includes('localhost') || portalUrl.includes('127.0.0.1');
    const portalDisplay = isLocalhost ? 'Workly Employee Portal' : portalUrl;

    return `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Account Activation</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f4f6f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b; line-height: 1.5;">
  <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #f4f6f9; padding: 30px 15px;">
    <tr>
      <td align="center">
        <!-- Main Card -->
        <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 580px; background-color: #ffffff; border-radius: 8px; border: 1px solid #e2e8f0; overflow: hidden;">
          <!-- Header Bar -->
          <tr>
            <td style="background-color: #1e1b4b; padding: 22px 30px; text-align: left;">
              <span style="color: #ffffff; font-size: 20px; font-weight: 700; letter-spacing: -0.3px;">${companyName}</span>
            </td>
          </tr>

          <!-- Body Content -->
          <tr>
            <td style="padding: 32px 30px 24px 30px;">
              <h2 style="margin: 0 0 16px 0; font-size: 18px; font-weight: 700; color: #0f172a;">Welcome to the team, ${employeeName}!</h2>
              <p style="margin: 0 0 20px 0; font-size: 14px; line-height: 1.6; color: #334155;">
                An employee account has been created for you at <strong>${companyName}</strong>. Please activate your account and choose your permanent password to complete setup.
              </p>

              <!-- Account Summary Box -->
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 24px;">
                <tr>
                  <td style="padding: 14px 18px;">
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
                      <tr>
                        <td style="padding: 4px 0; font-size: 13px; color: #64748b; font-weight: 600;" width="35%">Official Email:</td>
                        <td style="padding: 4px 0; font-size: 13px; color: #0f172a; font-family: monospace;">${officialEmail}</td>
                      </tr>
                      <tr>
                        <td style="padding: 4px 0; font-size: 13px; color: #64748b; font-weight: 600;">System Username:</td>
                        <td style="padding: 4px 0; font-size: 13px; color: #0f172a; font-family: monospace;">@${username}</td>
                      </tr>
                      <tr>
                        <td style="padding: 4px 0; font-size: 13px; color: #64748b; font-weight: 600;">Portal:</td>
                        <td style="padding: 4px 0; font-size: 13px; color: #0f172a;">
                          <a href="${portalUrl}" style="color: #2563eb; text-decoration: none;">${portalDisplay}</a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <!-- Call to Action Button -->
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin: 24px 0;">
                <tr>
                  <td align="center">
                    <a href="${activationLink}" target="_blank" style="background-color: #ea580c; color: #ffffff; text-decoration: none; padding: 13px 28px; border-radius: 6px; font-size: 14px; font-weight: 700; display: inline-block;">Activate Account & Set Password &rarr;</a>
                  </td>
                </tr>
              </table>

              <!-- Security Notice -->
              <div style="background-color: #fffbeb; border-left: 3px solid #f59e0b; padding: 12px 14px; border-radius: 4px; font-size: 12px; color: #92400e; margin-bottom: 20px;">
                <strong>Security note:</strong> This activation link is unique to your profile and expires in <strong>72 hours</strong>. Please do not forward this email to anyone.
              </div>

              <!-- Steps -->
              <p style="margin: 0 0 8px 0; font-size: 13px; font-weight: 700; color: #0f172a;">Setup Instructions:</p>
              <ol style="margin: 0 0 20px 0; padding-left: 20px; font-size: 13px; color: #475569; line-height: 1.6;">
                <li>Click the <strong>Activate Account & Set Password</strong> button above.</li>
                <li>Enter and confirm your chosen permanent secure password.</li>
                <li>Once activated, log in anytime at <a href="${portalUrl}" style="color: #ea580c; text-decoration: none;">${portalDisplay}</a> with your official email or username.</li>
              </ol>

              <p style="margin: 0; font-size: 12px; color: #64748b; line-height: 1.5;">
                If you did not expect this invitation or need assistance, please contact your administrator.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 16px 30px; text-align: center; font-size: 11px; color: #94a3b8; line-height: 1.4;">
              &copy; ${new Date().getFullYear()} ${companyName}. All rights reserved.<br />
              This is an automated administrative notification.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
  }

  async sendViaResendFallback({ client, personalEmail, subject, html, text, activationLink }) {
    const from =
      process.env.EMAIL_FROM ||
      process.env.RESEND_FROM ||
      'AIMV Tech <onboarding@resend.dev>';
    try {
      console.log(`[EmailService] Dispatching activation email via Resend HTTPS fallback to: ${personalEmail} (From: ${from})`);
      const { data, error } = await client.emails.send({
        from,
        to: personalEmail,
        subject,
        html,
        text,
      });

      if (error) {
        console.error('[EmailService] Resend API Error Response:', error);
        let userFriendlyError = error.message;
        if (error.message?.includes('validation_error') && from.includes('resend.dev')) {
          userFriendlyError = `Resend test domain (onboarding@resend.dev) can only send to your verified Resend account email. To deliver to ${personalEmail}, verify your custom domain in Resend.`;
        }
        return {
          success: false,
          status: 'Failed',
          provider: 'resend',
          error: userFriendlyError,
          recipient: personalEmail,
          sender: from,
          subject,
          activationLink,
          timestamp: new Date().toISOString(),
        };
      }

      console.log(`[EmailService] Resend accepted email. ID: ${data?.id}`);
      let rfcMessageId = null;
      try {
        const detail = await client.emails.get(data.id);
        rfcMessageId = detail?.data?.message_id || null;
      } catch (_) {}

      return {
        success: true,
        status: 'Accepted',
        provider: 'resend',
        emailId: data?.id,
        messageId: rfcMessageId || data?.id,
        rfcMessageId,
        recipient: personalEmail,
        sender: from,
        subject,
        activationLink,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      console.error('[EmailService] Resend API Exception:', this.sanitizeError(err));
      return {
        success: false,
        status: 'Failed',
        provider: 'resend',
        error: this.sanitizeError(err),
        recipient: personalEmail,
        sender: from,
        subject,
        activationLink,
        timestamp: new Date().toISOString(),
      };
    }
  }

  /**
   * Dispatches the account activation email to the employee's personal email address.
   * Primary provider: Gmail SMTP via Nodemailer.
   */
  async sendActivationEmail({
    employeeName,
    employeeId,
    personalEmail,
    officialEmail,
    username,
    activationToken,
    portalUrl: customPortalUrl,
    activationUrl: customActivationUrl,
    companyName = 'AIMV Tech',
    req = null,
  }) {
    if (!personalEmail) {
      throw new Error('Personal email address is required for onboarding activation email delivery.');
    }

    // Primary & exclusive provider: Gmail SMTP via Nodemailer
    if (this.getSmtpConfig().configured) {
      return this.sendActivationEmailViaGmailSmtp({
        employeeName,
        employeeId,
        personalEmail,
        officialEmail,
        username,
        activationToken,
        portalUrl: customPortalUrl,
        activationUrl: customActivationUrl,
        req,
      });
    }

    const portalUrl = this.getFrontendBaseUrl(req);
    const activationLink = buildActivationUrl({ req, portalUrl, activationToken });
    const subject = 'Welcome to AIMV Tech – Activate Your Employee Account';

    console.error('[EmailService] Email delivery failed: SMTP_USER and SMTP_APP_PASSWORD are not configured.');
    return {
      success: false,
      status: 'Failed',
      provider: 'gmail_smtp',
      error: 'Gmail SMTP credentials (SMTP_USER and SMTP_APP_PASSWORD) are missing or incomplete.',
      recipient: personalEmail,
      sender: 'noreply',
      subject,
      activationLink,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Generates responsive HTML email for self-service Password Reset.
   */
  generatePasswordResetHtml({ userName, officialEmail, resetUrl, portalUrl, expiresMinutes = 30 }) {
    return `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>AIMV Tech – Reset Your Portal Password</title>
</head>
<body style="margin: 0; padding: 0; background-color: #F8FAFC; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #0F172A; line-height: 1.6;">
  <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #F8FAFC; padding: 40px 15px;">
    <tr>
      <td align="center">
        <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 580px; background-color: #FFFFFF; border-radius: 8px; border: 1px solid #E2E8F0; overflow: hidden;">
          <tr>
            <td style="background-color: #0F172A; padding: 24px 32px; text-align: left; border-bottom: 2px solid #F97316;">
              <span style="color: #FFFFFF; font-size: 22px; font-weight: 800; letter-spacing: -0.5px;">AIMV <span style="color: #F97316;">Tech</span></span>
              <span style="display: block; color: #94A3B8; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; margin-top: 4px;">Password Reset Request</span>
            </td>
          </tr>
          <tr>
            <td style="padding: 32px;">
              <h2 style="margin: 0 0 14px 0; font-size: 18px; font-weight: 700; color: #0F172A;">Hello ${userName || 'Team Member'},</h2>
              <p style="margin: 0 0 18px 0; font-size: 14px; color: #334155;">
                We received a request to reset the password for your AIMV Tech portal account (<strong>${officialEmail}</strong>).
              </p>
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin: 26px 0;">
                <tr>
                  <td align="center">
                    <a href="${resetUrl}" target="_blank" style="background-color: #F97316; color: #FFFFFF; text-decoration: none; padding: 13px 32px; border-radius: 6px; font-size: 14px; font-weight: 700; display: inline-block;">RESET MY PASSWORD</a>
                  </td>
                </tr>
              </table>
              <p style="margin: 0 0 18px 0; font-size: 12px; color: #64748B; word-break: break-all;">
                <strong>Direct reset link:</strong><br />
                <a href="${resetUrl}" style="color: #2563EB; text-decoration: underline;">${resetUrl}</a>
              </p>
              <div style="background-color: #FFFBEB; border-left: 4px solid #F59E0B; padding: 12px 16px; border-radius: 4px; font-size: 12px; color: #92400E; margin-bottom: 18px;">
                This link expires in <strong>${expiresMinutes} minutes</strong> and can only be used once. If you did not request a password reset, you can safely ignore this email.
              </div>
              <p style="margin: 0; font-size: 13px; color: #334155;">
                Portal: <a href="${portalUrl}" style="color: #2563EB; text-decoration: none;">${portalUrl}</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
  }

  generatePasswordResetText({ userName, officialEmail, resetUrl, portalUrl, expiresMinutes = 30 }) {
    return `Hello ${userName || 'Team Member'},

We received a request to reset the password for your AIMV Tech portal account (${officialEmail}).

Reset your password using the link below (valid for ${expiresMinutes} minutes, single use):
${resetUrl}

Portal: ${portalUrl}

If you did not request this password reset, you can safely ignore this email.

Regards,
AIMV Tech Support`;
  }

  /**
   * Shared transactional email dispatcher: Gmail SMTP (port 465 + STARTTLS 587 fallback)
   * with Resend HTTPS fallback when configured.
   */
  async _sendTransactionalEmail({ recipientEmail, subject, html, text, linkUrl = '' }) {
    const recipient = String(recipientEmail || '').trim().toLowerCase();
    const smtp = this.getSmtpTransporter();
    if (smtp) {
      const fromHeader = `"${smtp.config.fromName.replace(/"/g, '')}" <${smtp.config.user}>`;
      const mailPayload = { from: fromHeader, to: recipient, subject, html, text };
      const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
      const activeTransport = isServerless ? this._createSmtpTransport(smtp.config) : smtp.transporter;
      try {
        let info;
        try {
          info = await activeTransport.sendMail(mailPayload);
        } catch (primaryErr) {
          if (this._isConnectionFailure(primaryErr) && smtp.config.port !== 587) {
            const fallbackTransport = this._createSmtpTransport(smtp.config, {
              port: 587,
              secure: false,
              requireTLS: true,
            });
            try {
              info = await fallbackTransport.sendMail(mailPayload);
            } finally {
              try { fallbackTransport.close(); } catch (_) {}
            }
          } else {
            throw primaryErr;
          }
        }
        const accepted = Array.isArray(info?.accepted) ? info.accepted : [];
        if (accepted.length === 0) {
          throw new Error('SMTP server did not accept the recipient address.');
        }
        return {
          success: true,
          status: 'Accepted',
          provider: 'gmail_smtp',
          messageId: info?.messageId || null,
          recipient,
          sender: smtp.config.user,
          subject,
        };
      } catch (err) {
        const formatted = this._formatSmtpFailure(err, smtp.config);
        console.error(
          `[EmailService] Transactional SMTP error for ${recipient} (host=${formatted.host}:${formatted.port}, secure=${formatted.secure}, user=${this._maskEmail(smtp.config.user)}, code=${formatted.errorCode || 'N/A'}, responseCode=${formatted.responseCode || 'N/A'}):`,
          formatted.safeError
        );
        if (formatted.troubleshooting) {
          console.error(`[EmailService] ${formatted.troubleshooting}`);
        }
        const resendClient = this.getClient();
        if (resendClient) {
          const fallback = await this.sendViaResendFallback({
            client: resendClient,
            personalEmail: recipient,
            subject,
            html,
            text,
            activationLink: linkUrl,
          });
          if (fallback.success) return fallback;
        }
        return {
          success: false,
          status: 'Failed',
          provider: 'gmail_smtp',
          isAuthFailure: formatted.isAuthFailure,
          isConnectionTimeout: formatted.isTimeout,
          errorCode: formatted.errorCode,
          responseCode: formatted.responseCode,
          error: formatted.userMessage,
          recipient,
          sender: smtp.config.user,
          subject,
        };
      } finally {
        if (isServerless && activeTransport) {
          try { activeTransport.close(); } catch (_) {}
        }
      }
    }

    const resendClient = this.getClient();
    if (resendClient) {
      return this.sendViaResendFallback({
        client: resendClient,
        personalEmail: recipient,
        subject,
        html,
        text,
        activationLink: linkUrl,
      });
    }

    return {
      success: false,
      status: 'Failed',
      provider: 'none',
      error: 'Email delivery service is not configured (missing SMTP or Resend credentials).',
      recipient,
      sender: 'noreply',
      subject,
    };
  }

  /**
   * Sends a password reset email via Gmail SMTP with Resend HTTPS fallback when configured.
   */
  async sendPasswordResetEmail({ userName, recipientEmail, officialEmail, resetToken, req = null }) {
    if (!recipientEmail) {
      throw new Error('Recipient email address is required to deliver password reset instructions.');
    }

    const recipient = recipientEmail.trim().toLowerCase();
    const portalUrl = resolveFrontendUrl({ req });
    const resetUrl = buildPasswordResetUrl({ req, portalUrl, resetToken });
    const subject = 'Password Reset Request – AIMV Tech Portal';
    const html = this.generatePasswordResetHtml({
      userName,
      officialEmail: officialEmail || recipient,
      resetUrl,
      portalUrl,
      expiresMinutes: 30,
    });
    const text = this.generatePasswordResetText({
      userName,
      officialEmail: officialEmail || recipient,
      resetUrl,
      portalUrl,
      expiresMinutes: 30,
    });

    return this._sendTransactionalEmail({
      recipientEmail: recipient,
      subject,
      html,
      text,
      linkUrl: resetUrl,
    });
  }

  /**
   * Backwards-compatible alias for sendActivationEmail.
   */
  async sendOnboardingEmail(params) {
    return this.sendActivationEmail(params);
  }
}

const emailService = new EmailService();
module.exports = emailService;
