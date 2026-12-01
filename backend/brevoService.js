/**
 * Brevo (formerly Sendinblue) Transactional Email Service Module
 * Handles automated employee welcome and account activation emails for AIMV Tech.
 *
 * Official API: POST https://api.brevo.com/v3/smtp/email
 * Headers:
 *   api-key: BREVO_API_KEY
 *   accept: application/json
 *   content-type: application/json
 */

const crypto = require('crypto');
const { resolveFrontendUrl, buildActivationUrl } = require('./urlConfig');

class BrevoService {
  constructor() {
    this.apiUrl = 'https://api.brevo.com/v3/smtp/email';
    // Deduplication cache: Map of `${email}:${type}` => timestamp
    this.recentSends = new Map();
    this.debounceMs = 5000; // 5-second idempotency window
  }

  getApiKey() {
    return (process.env.BREVO_API_KEY || '').trim();
  }

  getSenderEmail() {
    return (process.env.BREVO_SENDER_EMAIL || 'notifications@aimarkvent.com').trim();
  }

  getSenderName() {
    return (process.env.BREVO_SENDER_NAME || 'AIMV Tech HR Team').trim();
  }

  getPortalUrl(req = null) {
    return resolveFrontendUrl({ req });
  }

  isConfigured() {
    const key = this.getApiKey();
    return Boolean(key && !key.includes('your_') && !key.includes('placeholder'));
  }

  /**
   * Diagnostic check for Brevo configuration status
   */
  async getDiagnostics() {
    const apiKey = this.getApiKey();
    const isConfigured = this.isConfigured();
    const senderEmail = this.getSenderEmail();
    const senderName = this.getSenderName();
    let portalUrl = '';
    try {
      portalUrl = this.getPortalUrl();
    } catch (err) {
      portalUrl = `CONFIGURATION ERROR: ${err.message}`;
    }

    const diagnostics = {
      provider: 'brevo',
      configured: isConfigured,
      hasApiKey: Boolean(apiKey),
      maskedApiKey: apiKey ? `${apiKey.substring(0, 6)}...${apiKey.slice(-4)}` : null,
      senderEmail,
      senderName,
      portalUrl,
      accountDetails: null,
      accountError: null,
    };

    if (isConfigured) {
      try {
        const resp = await fetch('https://api.brevo.com/v3/account', {
          method: 'GET',
          headers: {
            'api-key': apiKey,
            accept: 'application/json',
          },
          signal: AbortSignal.timeout(6000),
        });

        if (resp.ok) {
          const data = await resp.json();
          diagnostics.accountDetails = {
            email: data.email,
            companyName: data.companyName,
            plan: data.plan?.[0]?.type || 'Standard',
            credits: data.plan?.[0]?.credits,
          };
        } else {
          const errData = await resp.json().catch(() => ({}));
          diagnostics.accountError = errData.message || `Brevo account error: HTTP ${resp.status}`;
        }
      } catch (err) {
        diagnostics.accountError = err.message;
      }
    }

    return diagnostics;
  }

  /**
   * Generates the official AIMV Tech responsive HTML activation email.
   */
  generateActivationHtml({ employeeName, employeeId, employeeEmail, activationUrl, portalUrl }) {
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

  /**
   * Generates matching plain-text alternative email content.
   */
  generateActivationText({ employeeName, employeeId, employeeEmail, activationUrl, portalUrl }) {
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
   * Core method to send a transactional email via Brevo's v3 SMTP endpoint.
   * POST https://api.brevo.com/v3/smtp/email
   */
  async sendTransactionalEmail({
    to, // Array of { email, name } OR string recipient email
    subject,
    htmlContent,
    textContent,
    tags = ['transactional'],
    timeoutMs = 15000,
  }) {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error('BREVO_API_KEY is not configured in backend/.env. Transactional email delivery requires a valid Brevo API key.');
    }

    const recipients = Array.isArray(to)
      ? to.map((r) => (typeof r === 'string' ? { email: r } : r))
      : [{ email: to }];

    if (recipients.length === 0 || !recipients[0].email) {
      throw new Error('Recipient email address is required.');
    }

    // Deduplication check: prevent duplicate requests within debounce window
    const primaryRecipient = recipients[0].email.toLowerCase().trim();
    const dedupKey = `${primaryRecipient}:${subject}`;
    const now = Date.now();
    const lastSent = this.recentSends.get(dedupKey);

    if (lastSent && now - lastSent < this.debounceMs) {
      const waitSec = Math.ceil((this.debounceMs - (now - lastSent)) / 1000);
      throw new Error(`Duplicate email request prevented. Please wait ${waitSec}s before resending to ${primaryRecipient}.`);
    }

    this.recentSends.set(dedupKey, now);

    // Clean up old deduplication cache entries periodically
    if (this.recentSends.size > 200) {
      for (const [k, ts] of this.recentSends.entries()) {
        if (now - ts > 60000) this.recentSends.delete(k);
      }
    }

    const payload = {
      sender: {
        name: this.getSenderName(),
        email: this.getSenderEmail(),
      },
      to: recipients,
      subject,
      htmlContent,
      textContent,
      tags,
    };

    console.log(`[BrevoService] Dispatching email to ${primaryRecipient} (Sender: ${payload.sender.email}, Subject: "${subject}")`);

    try {
      const response = await fetch(this.apiUrl, {
        method: 'POST',
        headers: {
          'api-key': apiKey,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });

      const responseBody = await response.json().catch(() => ({}));

      if (!response.ok) {
        const errorMsg = responseBody.message || responseBody.code || `Brevo API HTTP ${response.status} error`;
        console.error('[BrevoService] Brevo API Error:', responseBody);
        return {
          success: false,
          status: 'Failed',
          provider: 'brevo',
          error: errorMsg,
          rawError: responseBody,
          recipient: primaryRecipient,
          sender: payload.sender.email,
          subject,
          timestamp: new Date().toISOString(),
        };
      }

      // Successful Brevo API response gives { messageId: "<...>" }
      const messageId = responseBody.messageId || null;
      console.log(`[BrevoService] Brevo successfully accepted email. Message ID: ${messageId}`);

      return {
        success: true,
        status: 'Accepted',
        provider: 'brevo',
        messageId,
        recipient: primaryRecipient,
        sender: payload.sender.email,
        subject,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      console.error('[BrevoService] Network/API Exception:', err.message);
      return {
        success: false,
        status: 'Failed',
        provider: 'brevo',
        error: err.name === 'TimeoutError' ? 'Brevo API request timed out after 15 seconds.' : err.message,
        recipient: primaryRecipient,
        sender: this.getSenderEmail(),
        subject,
        timestamp: new Date().toISOString(),
      };
    }
  }

  /**
   * High-level method to send account welcome & activation email via Brevo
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
    req = null,
  }) {
    if (!personalEmail) {
      throw new Error('Personal email address is required to deliver the employee account activation link.');
    }

    const portalUrl = resolveFrontendUrl({ req, overrideUrl: customPortalUrl });
    const activationUrl =
      customActivationUrl ||
      buildActivationUrl({ req, portalUrl, activationToken });

    const subject = 'Welcome to AIMV Tech – Activate Your Employee Account';
    const htmlContent = this.generateActivationHtml({
      employeeName,
      employeeId: employeeId || `EMP-${username || 'NEW'}`,
      employeeEmail: officialEmail || personalEmail,
      activationUrl,
      portalUrl,
    });
    const textContent = this.generateActivationText({
      employeeName,
      employeeId: employeeId || `EMP-${username || 'NEW'}`,
      employeeEmail: officialEmail || personalEmail,
      activationUrl,
      portalUrl,
    });

    const result = await this.sendTransactionalEmail({
      to: [
        {
          name: employeeName,
          email: personalEmail.trim().toLowerCase(),
        },
      ],
      subject,
      htmlContent,
      textContent,
      tags: ['employee-activation', 'welcome-email'],
    });

    return {
      ...result,
      activationUrl,
      employeeId,
    };
  }

  /**
   * Validates Brevo webhook authenticity.
   * If BREVO_WEBHOOK_SECRET is set, checks for matching X-Brevo-Token header or ?token= param.
   */
  verifyWebhook(req) {
    const configuredSecret = (process.env.BREVO_WEBHOOK_SECRET || '').trim();
    if (!configuredSecret) {
      // If no secret configured yet, allow with warning
      return { verified: true, warning: 'BREVO_WEBHOOK_SECRET not set; request accepted without signature check.' };
    }

    const headerToken = req.headers['x-brevo-token'] || req.headers['x-webhook-token'];
    const queryToken = req.query?.token;
    const bodyToken = req.body?.['webhook-token'];

    const receivedToken = headerToken || queryToken || bodyToken;
    if (!receivedToken || receivedToken !== configuredSecret) {
      return { verified: false, error: 'Unauthorized webhook request: missing or invalid authentication token.' };
    }

    return { verified: true };
  }
}

const brevoService = new BrevoService();
module.exports = brevoService;
