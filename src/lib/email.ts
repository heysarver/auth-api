import sgMail from '@sendgrid/mail';
import nodemailer from 'nodemailer';
import { DEFAULT_OUTBOUND_TIMEOUT_MS } from './http-timeout.js';

// Cache email configuration at module load (computed once at startup)
export const EMAIL_CONFIG = {
  appName: process.env.APP_NAME || "MyApp",
  productionDomain: process.env.PRODUCTION_DOMAIN || "example.com",
  supportEmail: process.env.SUPPORT_EMAIL || `support@${process.env.PRODUCTION_DOMAIN || "example.com"}`,
  betterAuthUrl: process.env.BETTER_AUTH_URL || "http://localhost:3002",
  nodeEnv: process.env.NODE_ENV || "development",
  sendgridApiKey: process.env.SENDGRID_API_KEY,
  sendgridFromEmail: process.env.SENDGRID_FROM_EMAIL,
  sendgridFromName: process.env.SENDGRID_FROM_NAME,
  sendgridVerificationTemplateId: process.env.SENDGRID_VERIFICATION_TEMPLATE_ID,
  sendgridResetTemplateId: process.env.SENDGRID_RESET_TEMPLATE_ID,
  // SMTP fallback for dev (Mailpit)
  smtpHost: process.env.SMTP_HOST,
  smtpPort: parseInt(process.env.SMTP_PORT || "1025", 10),
  smtpFrom: process.env.SMTP_FROM || `noreply@${process.env.PRODUCTION_DOMAIN || "example.com"}`,
  // M7: bound outbound SMTP calls so a hung relay can't hold a worker forever
  smtpTimeout: Number(process.env.SMTP_TIMEOUT_MS) || DEFAULT_OUTBOUND_TIMEOUT_MS,
} as const;

// Initialize SendGrid with cached API key
if (EMAIL_CONFIG.sendgridApiKey) {
  sgMail.setApiKey(EMAIL_CONFIG.sendgridApiKey);
}

// SMTP transporter (Mailpit in dev, or any SMTP server)
const smtpTransport = EMAIL_CONFIG.smtpHost
  ? nodemailer.createTransport({
      host: EMAIL_CONFIG.smtpHost,
      port: EMAIL_CONFIG.smtpPort,
      secure: false,
      ignoreTLS: true,
      // M7: cap outbound SMTP handshakes so a stuck SMTP server cannot hold
      // the email path indefinitely.
      connectionTimeout: EMAIL_CONFIG.smtpTimeout,
      socketTimeout: EMAIL_CONFIG.smtpTimeout,
    })
  : null;

if (smtpTransport) {
  console.log(`📬 SMTP transport configured: ${EMAIL_CONFIG.smtpHost}:${EMAIL_CONFIG.smtpPort}`);
}

interface EmailOptions {
  to: string;
  subject: string;
  text?: string;
  html?: string;
  templateId?: string;
  dynamicTemplateData?: Record<string, any>;
}

/**
 * Domains that cannot receive mail. Sending to one wastes quota, produces a
 * bounce in some providers, and proves nothing. Test lanes use these on purpose,
 * so they are blocked outright in a deployed environment.
 */
const RESERVED_RECIPIENT_SUFFIXES = [
  "example.com",
  "example.net",
  "example.org",
  ".test",
  ".invalid",
  ".example",
  ".localhost",
];

function recipientDomain(address: string): string {
  const at = address.lastIndexOf("@");
  return at === -1 ? "" : address.slice(at + 1).trim().toLowerCase();
}

function isReservedRecipient(address: string): boolean {
  const domain = recipientDomain(address);
  return RESERVED_RECIPIENT_SUFFIXES.some(
    (suffix) => domain === suffix || domain.endsWith(suffix)
  );
}

/**
 * Explicit test-account suppression. Entries are exact addresses or "@domain"
 * entries, comma separated, so an agent probe that has to use a real domain can
 * be silenced without teaching the mailer to guess.
 */
function isSuppressedRecipient(address: string): boolean {
  const configured = (process.env.EMAIL_SUPPRESSED_RECIPIENTS ?? "").trim();
  if (!configured) return false;

  const target = address.trim().toLowerCase();
  const domain = recipientDomain(target);

  return configured
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .some((entry) =>
      entry.startsWith("@") ? domain === entry.slice(1) : entry === target
    );
}


/**
 * Generate verification email HTML using cached config
 */
export function getVerificationEmailHtml(verificationUrl: string): string {
  const { appName, supportEmail } = EMAIL_CONFIG;

  return `
      <!DOCTYPE html>
      <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
            .container { max-width: 600px; margin: 0 auto; padding: 20px; }
            .header { background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
            .content { background: #f9f9f9; padding: 30px; border: 1px solid #ddd; border-radius: 0 0 10px 10px; }
            .button { display: inline-block; padding: 12px 30px; background: #667eea; color: white; text-decoration: none; border-radius: 5px; margin: 20px 0; }
            .footer { margin-top: 30px; text-align: center; color: #777; font-size: 14px; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>Welcome to ${appName}!</h1>
            </div>
            <div class="content">
              <h2>Verify Your Email Address</h2>
              <p>Thanks for signing up! Please confirm your email address by clicking the button below:</p>
              <p style="text-align: center;">
                <a href="${verificationUrl}" class="button">Verify Email</a>
              </p>
              <p>Or copy and paste this link into your browser:</p>
              <p style="word-break: break-all; background: #fff; padding: 10px; border: 1px solid #ddd; border-radius: 5px;">
                ${verificationUrl}
              </p>
              <p>This link will expire in 24 hours.</p>
              <div class="footer">
                <p>If you didn't create an account with ${appName}, you can safely ignore this email.</p>
                <p>Need help? Contact us at ${supportEmail}</p>
              </div>
            </div>
          </div>
        </body>
      </html>
    `;
}

/**
 * Generate verification email plain text using cached config
 */
export function getVerificationEmailText(verificationUrl: string): string {
  const { appName, supportEmail } = EMAIL_CONFIG;

  return `
Welcome to ${appName}!

Please verify your email address by clicking this link:
${verificationUrl}

This link will expire in 24 hours.

If you didn't create an account with ${appName}, you can safely ignore this email.

Need help? Contact us at ${supportEmail}
    `.trim();
}

/**
 * Generate password reset email HTML using cached config
 */
export function getPasswordResetEmailHtml(resetUrl: string): string {
  const { supportEmail } = EMAIL_CONFIG;

  return `
      <!DOCTYPE html>
      <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
            .container { max-width: 600px; margin: 0 auto; padding: 20px; }
            .header { background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
            .content { background: #f9f9f9; padding: 30px; border: 1px solid #ddd; border-radius: 0 0 10px 10px; }
            .button { display: inline-block; padding: 12px 30px; background: #667eea; color: white; text-decoration: none; border-radius: 5px; margin: 20px 0; }
            .footer { margin-top: 30px; text-align: center; color: #777; font-size: 14px; }
            .warning { background: #fff3cd; border: 1px solid #ffc107; padding: 10px; border-radius: 5px; margin: 20px 0; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>Password Reset Request</h1>
            </div>
            <div class="content">
              <h2>Reset Your Password</h2>
              <p>We received a request to reset your password. Click the button below to choose a new password:</p>
              <p style="text-align: center;">
                <a href="${resetUrl}" class="button">Reset Password</a>
              </p>
              <p>Or copy and paste this link into your browser:</p>
              <p style="word-break: break-all; background: #fff; padding: 10px; border: 1px solid #ddd; border-radius: 5px;">
                ${resetUrl}
              </p>
              <div class="warning">
                <strong>⚠️ Important:</strong> This link will expire in 1 hour for security reasons.
              </div>
              <div class="footer">
                <p>If you didn't request a password reset, you can safely ignore this email.</p>
                <p>Need help? Contact us at ${supportEmail}</p>
              </div>
            </div>
          </div>
        </body>
      </html>
    `;
}

/**
 * Generate password reset email plain text using cached config
 */
export function getPasswordResetEmailText(resetUrl: string): string {
  const { supportEmail } = EMAIL_CONFIG;

  return `
Password Reset Request

We received a request to reset your password. Click this link to choose a new password:
${resetUrl}

This link will expire in 1 hour for security reasons.

If you didn't request a password reset, you can safely ignore this email.

Need help? Contact us at ${supportEmail}
    `.trim();
}

/**
 * Send an email using SendGrid
 */
export async function sendEmail(options: EmailOptions): Promise<void> {
  const { sendgridApiKey, appName, productionDomain, sendgridFromEmail, sendgridFromName } = EMAIL_CONFIG;

  // Only the production environment may deliver to a real inbox. Staging runs
  // the same SendGrid account as production, so a throwaway sign-up there lands
  // a hard bounce against the sending domain and costs sender reputation that
  // production pays for. Deliver to the sink address instead and keep the
  // intended recipient in the subject so the message stays traceable.
  //
  // An unset APP_ENVIRONMENT keeps the previous behavior, so local runs and the
  // unit suite are unaffected. Every deployed environment sets it.
  const appEnvironment = (process.env.APP_ENVIRONMENT ?? "").trim().toLowerCase();
  const deliverToRealRecipients =
    appEnvironment === "" || appEnvironment === "production";
  const sinkAddress = process.env.EMAIL_SINK_ADDRESS ?? EMAIL_CONFIG.supportEmail;

  // A test lane must not cost sender reputation. Two rules, both silent:
  // an explicitly suppressed address or domain never sends, and a deployed
  // environment never sends to a domain that cannot receive mail. An unset
  // APP_ENVIRONMENT keeps local runs and the unit suite unchanged.
  const suppressionReason = isSuppressedRecipient(options.to)
    ? "suppressed-recipient"
    : appEnvironment !== "" && isReservedRecipient(options.to)
      ? "reserved-domain"
      : null;

  if (suppressionReason) {
    console.log(
      `email-suppressed: ${options.to} (${suppressionReason})`
    );
    return;
  }

  const recipient = deliverToRealRecipients ? options.to : sinkAddress;
  const subject = deliverToRealRecipients
    ? options.subject
    : `[${appEnvironment} -> ${options.to}] ${options.subject}`;

  if (!deliverToRealRecipients) {
    console.log(
      `staging-email-sink: ${appEnvironment} message for ${options.to} redirected to ${sinkAddress}`
    );
  }

  // SMTP path (Mailpit in dev, or any SMTP server configured via SMTP_HOST)
  if (smtpTransport) {
    try {
      await smtpTransport.sendMail({
        from: EMAIL_CONFIG.smtpFrom,
        to: recipient,
        subject,
        text: options.text,
        html: options.html,
      });
      console.log(`✅ Email sent via SMTP to ${recipient}`);
    } catch (error) {
      console.error('❌ SMTP send error:', error);
      throw error;
    }
    return;
  }

  // If SendGrid is not configured either, log and return (for development)
  if (!sendgridApiKey) {
    // No transport configured (development): log only the envelope, never the
    // body. Reset mails carry a working token in their body.
    console.log('📧 Email would be sent (no transport configured):');
    console.log('To:', options.to);
    console.log('Subject:', options.subject);
    return;
  }

  const msg: any = {
    to: recipient,
    from: {
      email: sendgridFromEmail || `noreply@${productionDomain}`,
      name: sendgridFromName || appName
    },
    subject,
  };

  // Add content or template
  if (options.templateId) {
    msg.templateId = options.templateId;
    if (options.dynamicTemplateData) {
      msg.dynamicTemplateData = options.dynamicTemplateData;
    }
  } else {
    if (options.text) msg.text = options.text;
    if (options.html) msg.html = options.html;
  }

  try {
    await sgMail.send(msg);
    console.log(`✅ Email sent to ${options.to}`);
  } catch (error: any) {
    console.error('❌ Error sending email:', error);
    if (error.response) {
      console.error('SendGrid response:', error.response.body);
    }
    throw error;
  }
}

/**
 * Send verification email with a custom template
 */
export async function sendVerificationEmail(
  email: string,
  verificationUrl: string,
  _token: string
): Promise<void> {
  const { appName, supportEmail, sendgridVerificationTemplateId } = EMAIL_CONFIG;

  if (sendgridVerificationTemplateId) {
    // Use SendGrid dynamic template
    await sendEmail({
      to: email,
      subject: 'Verify your email address',
      templateId: sendgridVerificationTemplateId,
      dynamicTemplateData: {
        verification_url: verificationUrl,
        app_name: appName,
        support_email: supportEmail
      }
    });
  } else {
    // Use plain HTML/text fallback with template generator functions
    const html = getVerificationEmailHtml(verificationUrl);
    const text = getVerificationEmailText(verificationUrl);

    await sendEmail({
      to: email,
      subject: `Verify your email address - ${appName}`,
      text,
      html
    });
  }
}

/**
 * Send password reset email
 */
export async function sendPasswordResetEmail(
  email: string,
  resetUrl: string,
  _token: string
): Promise<void> {
  const { appName, supportEmail, sendgridResetTemplateId } = EMAIL_CONFIG;

  if (sendgridResetTemplateId) {
    // Use SendGrid dynamic template
    await sendEmail({
      to: email,
      subject: 'Reset your password',
      templateId: sendgridResetTemplateId,
      dynamicTemplateData: {
        reset_url: resetUrl,
        app_name: appName,
        support_email: supportEmail
      }
    });
  } else {
    // Use plain HTML/text fallback with template generator functions
    const html = getPasswordResetEmailHtml(resetUrl);
    const text = getPasswordResetEmailText(resetUrl);

    await sendEmail({
      to: email,
      subject: `Reset your password - ${appName}`,
      text,
      html
    });
  }
}
