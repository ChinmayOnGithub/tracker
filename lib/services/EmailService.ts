import { logger } from '@/lib/logger'

export interface EmailTemplate {
  id: string
  variables: Record<string, string | number>
}

export interface EmailMessage {
  to: string
  subject?: string
  html?: string
  text?: string
  template?: EmailTemplate
}

export interface EmailProvider {
  name: string
  isConfigured(): boolean
  send(message: EmailMessage): Promise<boolean>
}

export class MockEmailProvider implements EmailProvider {
  name = 'MOCK'
  public sentEmails: EmailMessage[] = []

  isConfigured(): boolean {
    return true
  }

  async send(message: EmailMessage): Promise<boolean> {
    this.sentEmails.push(message)
    logger.info('EmailService', 'Mock email accepted.')
    return true
  }

  clear(): void {
    this.sentEmails = []
  }
}

export class ConsoleEmailProvider implements EmailProvider {
  name = 'CONSOLE'

  isConfigured(): boolean {
    return process.env.NODE_ENV !== 'production'
  }

  async send(message: EmailMessage): Promise<boolean> {
    logger.info('EmailService', 'Development email simulated.', {
      subject: message.subject || 'Template email'
    })
    return true
  }
}

export class UnconfiguredEmailProvider implements EmailProvider {
  name = 'UNCONFIGURED'

  isConfigured(): boolean {
    return false
  }

  async send(message: EmailMessage): Promise<boolean> {
    const domain = message.to.includes('@') ? message.to.split('@')[1] : 'unknown'
    logger.warn('EmailService', 'Email provider is not configured. Email was not delivered.', {
      toDomain: domain,
      subject: message.subject || 'Template email'
    })
    return false
  }
}

export class ResendEmailProvider implements EmailProvider {
  name = 'RESEND'
  private apiKey: string
  private fromEmail: string

  constructor(apiKey: string, fromEmail = process.env.EMAIL_FROM || '') {
    this.apiKey = apiKey
    this.fromEmail = fromEmail.trim()
  }

  isConfigured(): boolean {
    if (!this.apiKey || !this.fromEmail) return false

    const bracketedAddress = this.fromEmail.match(/<([^<>]+)>/)
    const address = bracketedAddress?.[1] || this.fromEmail
    const at = address.lastIndexOf('@')
    if (at <= 0 || at === address.length - 1) return false

    const domain = address.slice(at + 1).toLowerCase()
    if (process.env.NODE_ENV === 'production' && domain === 'resend.dev') return false
    return true
  }

  async send(message: EmailMessage): Promise<boolean> {
    if (!this.isConfigured()) {
      logger.error('EmailService', 'Resend is not configured. Set RESEND_API_KEY and EMAIL_FROM to a sender on a verified domain.')
      return false
    }

    try {
      const payload = message.template
        ? {
            from: this.fromEmail,
            to: message.to,
            template: {
              id: message.template.id,
              variables: message.template.variables
            }
          }
        : {
            from: this.fromEmail,
            to: message.to,
            subject: message.subject,
            html: message.html,
            text: message.text
          }

      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      })

      if (!res.ok) {
        let providerCode: string | undefined
        let providerName: string | undefined
        try {
          const response = await res.json() as {
            name?: unknown
            code?: unknown
            error?: unknown
          }
          providerName = typeof response.name === 'string' ? response.name : undefined
          providerCode = typeof response.code === 'string' ? response.code : undefined
          if (!providerCode && typeof response.error === 'string') providerCode = response.error
        } catch {
          // Status alone is sufficient when the provider response is not JSON.
        }

        logger.error('EmailService', 'Resend rejected the email request.', {
          status: res.status,
          providerName,
          providerCode
        })
        return false
      }

      return true
    } catch (err) {
      logger.error('EmailService', 'Network failure while sending email via Resend.', {
        errorName: err instanceof Error ? err.name : 'UnknownError'
      })
      return false
    }
  }
}

function resolveDefaultProvider(): EmailProvider {
  if (process.env.NODE_ENV === 'test') {
    return new MockEmailProvider()
  }

  const resendKey = process.env.RESEND_API_KEY
  if (resendKey) {
    const defaultSender = 'Tracker OS <no-reply@chinmaypatil.com>'
    const configuredSender = process.env.EMAIL_FROM?.trim()
    const sender = configuredSender && !configuredSender.toLowerCase().includes('@resend.dev')
      ? configuredSender
      : defaultSender
    return new ResendEmailProvider(resendKey, sender)
  }

  if (process.env.NODE_ENV === 'production') {
    return new UnconfiguredEmailProvider()
  }

  return new ConsoleEmailProvider()
}

let activeProvider: EmailProvider = resolveDefaultProvider()

export class EmailService {
  public static setProvider(provider: EmailProvider | null): void {
    activeProvider = provider || resolveDefaultProvider()
  }

  public static getProvider(): EmailProvider {
    return activeProvider
  }

  public static isConfigured(): boolean {
    return activeProvider.isConfigured()
  }

  public static async sendEmail(message: EmailMessage): Promise<boolean> {
    try {
      return await activeProvider.send(message)
    } catch (err) {
      logger.error('EmailService', 'Failed to send email.', {
        errorName: err instanceof Error ? err.name : 'UnknownError'
      })
      return false
    }
  }

  /**
   * Sends a password reset email. A published Resend template is used when
   * RESEND_PASSWORD_RESET_TEMPLATE_ID is set; otherwise the built-in template
   * keeps password recovery functional without dashboard setup.
   */
  public static async sendPasswordResetEmail(to: string, resetUrl: string): Promise<boolean> {
    const templateId = process.env.RESEND_PASSWORD_RESET_TEMPLATE_ID?.trim()

    if (templateId) {
      return this.sendEmail({
        to,
        template: {
          id: templateId,
          variables: {
            APP_NAME: 'Tracker OS',
            RESET_URL: resetUrl,
            EXPIRY_MINUTES: 30
          }
        }
      })
    }

    const subject = 'Reset your Tracker OS password'
    const text = `You requested a password reset for Tracker OS.

Use this link to set a new password:
${resetUrl}

This link expires in 30 minutes. If you did not request this, you can ignore this email.`
    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #1e293b;">
        <h2 style="color: #0f172a; margin-bottom: 16px;">Reset your Tracker OS password</h2>
        <p style="margin-bottom: 24px; line-height: 1.6;">You requested a password reset. Click the button below to set a new password. This link is valid for <strong>30 minutes</strong>.</p>
        <p style="margin-bottom: 24px;">
          <a href="${resetUrl}" style="background-color: #2563eb; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600; display: inline-block;">Reset Password</a>
        </p>
        <p style="font-size: 13px; color: #64748b; line-height: 1.5;">If the button does not work, copy and paste this URL into your browser:<br/><span style="color: #2563eb; word-break: break-all;">${resetUrl}</span></p>
        <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 32px 0;" />
        <p style="font-size: 12px; color: #94a3b8;">If you did not request a password reset, no action is needed. Your account remains secure.</p>
      </div>
    `

    return this.sendEmail({ to, subject, html, text })
  }
}
