import { afterEach, describe, expect, test } from 'bun:test'
import { EmailService, MockEmailProvider, ResendEmailProvider, type EmailMessage } from '@/lib/services/EmailService'

const originalNodeEnv = process.env.NODE_ENV
const originalFetch = globalThis.fetch
const originalTemplateId = process.env.RESEND_PASSWORD_RESET_TEMPLATE_ID
const originalResendApiKey = process.env.RESEND_API_KEY
const originalEmailFrom = process.env.EMAIL_FROM

const message: EmailMessage = {
  to: 'recipient@example.net',
  subject: 'Password reset',
  text: 'Reset link',
  html: '<p>Reset link</p>'
}

afterEach(() => {
  if (originalNodeEnv === undefined) {
    Reflect.deleteProperty(process.env, 'NODE_ENV')
  } else {
    Reflect.set(process.env, 'NODE_ENV', originalNodeEnv)
  }

  if (originalTemplateId === undefined) {
    delete process.env.RESEND_PASSWORD_RESET_TEMPLATE_ID
  } else {
    process.env.RESEND_PASSWORD_RESET_TEMPLATE_ID = originalTemplateId
  }

  if (originalResendApiKey === undefined) {
    delete process.env.RESEND_API_KEY
  } else {
    process.env.RESEND_API_KEY = originalResendApiKey
  }

  if (originalEmailFrom === undefined) {
    delete process.env.EMAIL_FROM
  } else {
    process.env.EMAIL_FROM = originalEmailFrom
  }

  globalThis.fetch = originalFetch
  EmailService.setProvider(null)
})

describe('Resend email delivery configuration', () => {
  test('rejects the shared Resend test sender in production', () => {
    Reflect.set(process.env, 'NODE_ENV', 'production')
    const provider = new ResendEmailProvider('test-api-key', 'Tracker OS <onboarding@resend.dev>')
    expect(provider.isConfigured()).toBe(false)
  })

  test('requires an API key and an explicit sender', () => {
    Reflect.set(process.env, 'NODE_ENV', 'production')
    expect(new ResendEmailProvider('', 'Tracker OS <no-reply@example.com>').isConfigured()).toBe(false)
    expect(new ResendEmailProvider('test-api-key', '').isConfigured()).toBe(false)
  })

  test('rejects malformed sender addresses', () => {
    Reflect.set(process.env, 'NODE_ENV', 'production')
    expect(new ResendEmailProvider('test-api-key', 'Tracker OS <bad sender@chinmaypatil.com>').isConfigured()).toBe(false)
    expect(new ResendEmailProvider('test-api-key', 'Tracker OS <no-reply@localhost>').isConfigured()).toBe(false)
  })

  test('accepts a sender on a custom domain', () => {
    Reflect.set(process.env, 'NODE_ENV', 'production')
    const provider = new ResendEmailProvider('test-api-key', 'Tracker OS <no-reply@chinmaypatil.com>')
    expect(provider.isConfigured()).toBe(true)
  })

  test('replaces a legacy Resend test sender with the verified sender', () => {
    Reflect.set(process.env, 'NODE_ENV', 'production')
    process.env.RESEND_API_KEY = 'test-api-key'
    process.env.EMAIL_FROM = 'Tracker OS <onboarding@resend.dev>'

    EmailService.setProvider(null)

    const provider = EmailService.getProvider()
    expect(provider).toBeInstanceOf(ResendEmailProvider)
    expect(provider.isConfigured()).toBe(true)
  })

  test('returns true when Resend accepts an inline email', async () => {
    Reflect.set(process.env, 'NODE_ENV', 'production')
    globalThis.fetch = (async () => new Response(JSON.stringify({ id: 'email-id' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })) as unknown as typeof fetch

    const provider = new ResendEmailProvider('test-api-key', 'Tracker OS <no-reply@chinmaypatil.com>')
    expect(await provider.send(message)).toBe(true)
  })

  test('sends a published Resend template with its variables', async () => {
    Reflect.set(process.env, 'NODE_ENV', 'production')
    let requestBody: Record<string, unknown> | undefined

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>
      return new Response(JSON.stringify({ id: 'email-id' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }) as unknown as typeof fetch

    const provider = new ResendEmailProvider('test-api-key', 'Tracker OS <no-reply@chinmaypatil.com>')
    const templateMessage: EmailMessage = {
      to: 'recipient@example.net',
      template: {
        id: 'password-reset-template-id',
        variables: {
          APP_NAME: 'Tracker OS',
          RESET_URL: 'https://tracker.example/reset-password?token=secret',
          EXPIRY_MINUTES: 30
        }
      }
    }

    expect(await provider.send(templateMessage)).toBe(true)
    expect(requestBody).toEqual({
      from: 'Tracker OS <no-reply@chinmaypatil.com>',
      to: ['recipient@example.net'],
      template: {
        id: 'password-reset-template-id',
        variables: {
          APP_NAME: 'Tracker OS',
          RESET_URL: 'https://tracker.example/reset-password?token=secret',
          EXPIRY_MINUTES: 30
        }
      }
    })
  })

  test('returns false when Resend rejects the request', async () => {
    Reflect.set(process.env, 'NODE_ENV', 'production')
    globalThis.fetch = (async () => new Response(JSON.stringify({
      name: 'validation_error',
      message: 'Recipient is not allowed in test mode'
    }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    })) as unknown as typeof fetch

    const provider = new ResendEmailProvider('test-api-key', 'Tracker OS <no-reply@chinmaypatil.com>')
    expect(await provider.send(message)).toBe(false)
  })

  test('returns false when the network request fails', async () => {
    Reflect.set(process.env, 'NODE_ENV', 'production')
    globalThis.fetch = (async () => {
      throw new TypeError('Network unavailable')
    }) as unknown as typeof fetch

    const provider = new ResendEmailProvider('test-api-key', 'Tracker OS <no-reply@chinmaypatil.com>')
    expect(await provider.send(message)).toBe(false)
  })

  test('uses the published template ID for password reset requests', async () => {
    process.env.RESEND_PASSWORD_RESET_TEMPLATE_ID = 'password-reset-template-id'
    const provider = new MockEmailProvider()
    EmailService.setProvider(provider)

    const sent = await EmailService.sendPasswordResetEmail(
      'recipient@example.net',
      'https://tracker.example/reset-password?token=secret'
    )

    expect(sent).toBe(true)
    expect(provider.sentEmails[0]?.template).toEqual({
      id: 'password-reset-template-id',
      variables: {
        APP_NAME: 'Tracker OS',
        RESET_URL: 'https://tracker.example/reset-password?token=secret',
        EXPIRY_MINUTES: 30
      }
    })
    expect(provider.sentEmails[0]?.html).toBeUndefined()
  })

  test('escapes reset URLs in the built-in HTML email', async () => {
    delete process.env.RESEND_PASSWORD_RESET_TEMPLATE_ID
    const provider = new MockEmailProvider()
    EmailService.setProvider(provider)

    const resetUrl = 'https://tracker.example/reset?token=abc&name=<script>'
    const sent = await EmailService.sendPasswordResetEmail('recipient@example.net', resetUrl)

    expect(sent).toBe(true)
    expect(provider.sentEmails[0]?.html).toContain('token=abc&amp;name=&lt;script&gt;')
    expect(provider.sentEmails[0]?.text).toContain(resetUrl)
  })

  test('uses the built-in email when no template ID is configured', async () => {
    delete process.env.RESEND_PASSWORD_RESET_TEMPLATE_ID
    const provider = new MockEmailProvider()
    EmailService.setProvider(provider)

    const sent = await EmailService.sendPasswordResetEmail(
      'recipient@example.net',
      'https://tracker.example/reset-password?token=secret'
    )

    expect(sent).toBe(true)
    expect(provider.sentEmails[0]?.subject).toBe('Reset your Tracker OS password')
    expect(provider.sentEmails[0]?.html).toContain('Reset Password')
    expect(provider.sentEmails[0]?.template).toBeUndefined()
  })
})
