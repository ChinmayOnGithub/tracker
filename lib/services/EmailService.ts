import { Resend } from 'resend'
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

function getSenderAddress(sender: string): string {
  const bracketedAddress = sender.match(/<([^<>]+)>/)
  return (bracketedAddress?.[1] || sender).trim()
}

function isValidSender(sender: string): boolean {
  const address = getSenderAddress(sender)
  const match = address.match(/^[^\\s<>@]+@([^\\s<>@]+)$/)
  if (!match) return false

  const domain = match[1].toLowerCase()
  if (process.env.NODE_ENV === 'production' && domain === 'resend.dev') return false
  return domain.includes('.') && !domain.startsWith('.') && !domain.endsWith('.')
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }
    return entities[character]
  })
}

export class ResendEmailProvider implements EmailProvider {
  name = 'RESEND'
  private resend: Resend | null
  private fromEmail: string

  constructor(apiKey: string, fromEmail = process.env.EMAIL_FROM || '') {
    this.resend = apiKey ? new Resend(apiKey) : null
    this.fromEmail = fromEmail.trim()
  }

  isConfigured(): boolean {
    return Boolean(this.resend && this.fromEmail && isValidSender(this.fromEmail))
  }

  async send(message: EmailMessage): Promise<boolean> {
    if (!this.isConfigured()) {
      logger.error('EmailService', 'Resend is not configured. Set RESEND_API_KEY and EMAIL_FROM to a sender on a verified domain.')
      return false
    }

    try {
      const requestOptions = { signal: AbortSignal.timeout(10_000) }
      const result = message.template
        ? await this.resend!.emails.send({
            from: this.fromEmail,
            to: [message.to],
            template: {
              id: message.template.id,
              variables: message.template.variables
            }
          }, requestOptions)
        : await this.sendInlineEmail(message, requestOptions)

      const { data, error } = result

      if (error) {
        logger.error('EmailService', 'Resend rejected the email request.', {
          statusCode: 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : undefined,
          errorName: error.name || 'ResendError'
        })
        return false
      }

      if (!data?.id) {
        logger.error('EmailService', 'Resend returned no email ID for the accepted request.')
        return false
      }

      logger.info('EmailService', 'Resend accepted an email request.', {
        emailId: data.id
      })
      return true
    } catch (err) {
      logger.error('EmailService', 'Network failure while sending email via Resend.', {
        errorName: err instanceof Error ? err.name : 'UnknownError'
      })
      return false
    }
  }

  private async sendInlineEmail(
    message: EmailMessage,
    requestOptions: { signal: AbortSignal }
  ) {
    if (!message.html && !message.text) {
      logger.error('EmailService', 'Email request has no HTML or text content.')
      return { data: null, error: new Error('Email content is required.') }
    }

    const content = message.html
      ? { html: message.html }
      : { text: message.text! }

    return this.resend!.emails.send({
      from: this.fromEmail,
      to: [message.to],
      subject: message.subject || 'Tracker OS notification',
      ...content
    }, requestOptions)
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
    const safeResetUrl = escapeHtml(resetUrl)
    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #1e293b;">
        <h2 style="color: #0f172a; margin-bottom: 16px;">Reset your Tracker OS password</h2>
        <p style="margin-bottom: 24px; line-height: 1.6;">You requested a password reset. Click the button below to set a new password. This link is valid for <strong>30 minutes</strong>.</p>
        <p style="margin-bottom: 24px;">
          <a href="${safeResetUrl}" style="background-color: #2563eb; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600; display: inline-block;">Reset Password</a>
        </p>
        <p style="font-size: 13px; color: #64748b; line-height: 1.5;">If the button does not work, copy and paste this URL into your browser:<br/><a href="${safeResetUrl}" style="color: #2563eb; word-break: break-all;">${safeResetUrl}</a></p>
        <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 32px 0;" />
        <p style="font-size: 12px; color: #94a3b8;">If you did not request a password reset, no action is needed. Your account remains secure.</p>
      </div>
    `

    return this.sendEmail({ to, subject, html, text })
  }
}
