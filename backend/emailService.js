const { Resend } = require('resend');
const nodemailer = require('nodemailer');
const brevoService = require('./brevoService');

class EmailService {
  constructor() {
    this.resendClient = null;
    this.transporter = null;
    this.brevo = brevoService;
    this.initClients();
  }

  initClients() {
    // 1. Initialize Resend Client
    const resendApiKey = process.env.RESEND_API_KEY;
    if (resendApiKey && !resendApiKey.includes('your_') && !resendApiKey.includes('placeholder')) {
      try {
        this.resendClient = new Resend(resendApiKey.trim());
        console.log('[EmailService] Resend SDK client successfully initialized.');
      } catch (err) {
        console.error('[EmailService] Failed to initialize Resend client:', err.message);
        this.resendClient = null;
      }
    } else {
      this.resendClient = null;
    }

    // 2. Initialize SMTP Transporter as secondary/legacy fallback
    const host = process.env.EMAIL_HOST || process.env.SMTP_HOST;
    const user = process.env.EMAIL_USERNAME || process.env.SMTP_USER;
    const pass = process.env.EMAIL_PASSWORD || process.env.SMTP_PASS;
    const port = parseInt(process.env.EMAIL_PORT || process.env.SMTP_PORT || '587', 10);
    const secure = process.env.EMAIL_SECURE === 'true' || port === 465;

    if (host && user && pass) {
      try {
        this.transporter = nodemailer.createTransport({
          host,
          port,
          secure,
          auth: { user, pass },
        });
        console.log(`[EmailService] SMTP transporter initialized for host: ${host}:${port}`);
      } catch (err) {
        console.error('[EmailService] Failed to initialize SMTP transporter:', err.message);
        this.transporter = null;
      }
    } else {
      this.transporter = null;
    }

    if (!this.resendClient && !this.transporter) {
      console.warn('[EmailService] Neither RESEND_API_KEY nor SMTP credentials configured. Live email delivery requires RESEND_API_KEY in backend/.env.');
    }
  }

  getClient() {
    if (!this.resendClient && process.env.RESEND_API_KEY) {
      this.initClients();
    }
    return this.resendClient;
  }

  isConfigured() {
    return Boolean(this.brevo.isConfigured() || this.getClient() || this.transporter);
  }

  getProvider() {
    if (this.brevo.isConfigured()) return 'brevo';
    if (this.getClient()) return 'resend';
    if (this.transporter) return 'smtp';
    return 'none';
  }

  getFrontendBaseUrl() {
    return (
      process.env.FRONTEND_URL ||
      process.env.FRONTEND_BASE_URL ||
      'http://localhost:5173'
    ).replace(/\/$/, '');
  }

  /**
   * Diagnostic check for Resend API key and sending domain status
   */
  async getDiagnostics() {
    const resendApiKey = process.env.RESEND_API_KEY || '';
    const emailFrom = process.env.EMAIL_FROM || process.env.RESEND_FROM || '';
    const frontendUrl = this.getFrontendBaseUrl();
    const client = this.getClient();
    const hasResendKey = Boolean(
      resendApiKey &&
      !resendApiKey.includes('your_') &&
      !resendApiKey.includes('placeholder')
    );

    const diagnostics = {
      provider: this.getProvider(),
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

  /**
   * Dispatches the account activation email to the employee's personal email address via Resend.
   */
  async sendActivationEmail({
    employeeName,
    personalEmail,
    officialEmail,
    username,
    activationToken,
    companyName = 'Workly Enterprise',
  }) {
    if (!personalEmail) {
      throw new Error('Personal email address is required for onboarding activation email delivery.');
    }

    const client = this.getClient();
    const portalUrl = this.getFrontendBaseUrl();
    const activationLink = `${portalUrl}?activate=${encodeURIComponent(activationToken)}`;

    const subject = `Activate Your ${companyName} Account – ${employeeName}`;
    const html = this.generateActivationHtml({
      employeeName,
      companyName,
      username,
      officialEmail,
      activationLink,
      loginUrl: portalUrl,
    });
    const text = `Hello ${employeeName},\n\nAn account has been created for you at ${companyName}.\n\nPlease activate your account and set your permanent password using the following link:\n${activationLink}\n\nOfficial Email: ${officialEmail}\nUsername: @${username}\n\nThis activation link expires in 72 hours.\n\nThank you,\n${companyName}`;

    const from =
      process.env.EMAIL_FROM ||
      process.env.RESEND_FROM ||
      `Workly Enterprise <onboarding@resend.dev>`;

    // 0. Primary Provider: Brevo Delivery
    if (this.brevo.isConfigured() || process.env.BREVO_API_KEY) {
      console.log(`[EmailService] Prioritizing Brevo delivery for activation email to: ${personalEmail}`);
      const brevoResult = await this.brevo.sendActivationEmail({
        employeeName,
        employeeId: username || `EMP-${Date.now()}`,
        personalEmail,
        officialEmail,
        username,
        activationToken,
        portalUrl,
        activationUrl: activationLink,
      });
      return brevoResult;
    }

    // 1. Secondary: Resend Delivery
    if (client) {
      try {
        console.log(`[EmailService] Dispatching activation email via Resend to: ${personalEmail} (From: ${from})`);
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
            rawError: error,
            recipient: personalEmail,
            sender: from,
            subject,
            activationLink,
            timestamp: new Date().toISOString(),
          };
        }

        console.log(`[EmailService] Resend accepted email. ID: ${data?.id}`);

        // Fetch detailed email metadata from Resend to capture RFC Message-ID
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
        console.error('[EmailService] Resend API Exception:', err.message);
        return {
          success: false,
          status: 'Failed',
          provider: 'resend',
          error: err.message,
          recipient: personalEmail,
          sender: from,
          subject,
          activationLink,
          timestamp: new Date().toISOString(),
        };
      }
    }

    // 2. Secondary: SMTP Delivery
    if (this.transporter) {
      try {
        console.log(`[EmailService] Dispatching activation email via SMTP to: ${personalEmail}`);
        const info = await this.transporter.sendMail({
          from,
          to: personalEmail,
          subject,
          html,
          text,
        });
        console.log(`[EmailService] SMTP email sent. Message ID: ${info.messageId}`);
        return {
          success: true,
          status: 'Accepted',
          provider: 'smtp',
          messageId: info.messageId,
          rfcMessageId: info.messageId,
          recipient: personalEmail,
          sender: from,
          subject,
          activationLink,
          timestamp: new Date().toISOString(),
        };
      } catch (err) {
        console.error('[EmailService] SMTP send error:', err.message);
        return {
          success: false,
          status: 'Failed',
          provider: 'smtp',
          error: err.message,
          recipient: personalEmail,
          sender: from,
          subject,
          activationLink,
          timestamp: new Date().toISOString(),
        };
      }
    }

    // 3. Neither provider configured
    console.error(`[EmailService] Real email delivery failed: RESEND_API_KEY is not configured in backend/.env.`);
    return {
      success: false,
      status: 'Failed',
      provider: 'none',
      error: 'RESEND_API_KEY is missing in backend/.env. Real email delivery to personal inboxes cannot proceed without a valid Resend API key.',
      recipient: personalEmail,
      sender: from,
      subject,
      activationLink,
      timestamp: new Date().toISOString(),
    };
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
