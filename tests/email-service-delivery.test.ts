import { afterEach, describe, expect, test } from 'bun:test'
import { ResendEmailProvider, type EmailMessage } from '@/lib/services/EmailService'

const originalNodeEnv = process.env.NODE_ENV
const originalFetch = globalThis.fetch

const message: EmailMessage = {
  to: 'recipient@example.net',
  subject: 'Password reset',
  text: 'Reset link',
  html: '<p>Reset link</p>'
}

afterEach(() => {
  if (originalNodeEnv === undefined) {
    delete process.env.NODE_ENV
  } else {
    process.env.NODE_ENV = originalNodeEnv
  }
  globalThis.fetch = originalFetch
})

describe('Resend email delivery configuration', () => {
  test('does not treat the shared Resend test sender as production-ready', () => {
    process.env.NODE_ENV = 'production'
    const provider = new ResendEmailProvider(
      'test-api-key',
      'Tracker OS <onboarding@resend.dev>'
    )

    expect(provider.isConfigured()).toBe(false)
  })

  test('requires both an API key and an explicit sender', () => {
    process.env.NODE_ENV = 'production'

    expect(new ResendEmailProvider('', 'Tracker OS <no-reply@example.com>').isConfigured()).toBe(false)
    expect(new ResendEmailProvider('test-api-key', '').isConfigured()).toBe(false)
  })

  test('accepts a sender on a configured custom domain', () => {
    process.env.NODE_ENV = 'production'
    const provider = new ResendEmailProvider(
      'test-api-key',
      'Tracker OS <no-reply@example.com>'
    )

    expect(provider.isConfigured()).toBe(true)
  })

  test('returns true when Resend accepts the email request', async () => {
    process.env.NODE_ENV = 'production'
    globalThis.fetch = (async () => new Response(JSON.stringify({ id: 'email-id' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })) as typeof fetch

    const provider = new ResendEmailProvider(
      'test-api-key',
      'Tracker OS <no-reply@example.com>'
    )

    expect(await provider.send(message)).toBe(true)
  })

  test('returns false when Resend rejects the request', async () => {
    process.env.NODE_ENV = 'production'
    globalThis.fetch = (async () => new Response(JSON.stringify({
      name: 'validation_error',
      message: 'Recipient is not allowed in test mode'
    }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    })) as typeof fetch

    const provider = new ResendEmailProvider(
      'test-api-key',
      'Tracker OS <no-reply@example.com>'
    )

    expect(await provider.send(message)).toBe(false)
  })

  test('returns false when the network request fails', async () => {
    process.env.NODE_ENV = 'production'
    globalThis.fetch = (async () => {
      throw new TypeError('Network unavailable')
    }) as typeof fetch

    const provider = new ResendEmailProvider(
      'test-api-key',
      'Tracker OS <no-reply@example.com>'
    )

    expect(await provider.send(message)).toBe(false)
  })
})
