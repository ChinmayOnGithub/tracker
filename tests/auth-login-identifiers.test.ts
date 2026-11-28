import { afterEach, describe, expect, it } from 'bun:test'
import { db } from '@/lib/db'
import { AuthService } from '@/lib/services/AuthService'
import { CredentialService } from '@/lib/services/CredentialService'

const originalFindFirst = db.user.findFirst

afterEach(() => {
  ;(db.user as unknown as { findFirst: unknown }).findFirst = originalFindFirst
})

describe('AuthService login identifiers', () => {
  it('allows a user to log in with the email address used for password recovery', async () => {
    const username = 'tracker_owner'
    const email = 'owner@example.com'
    const password = 'NewSecurePassword123!'
    const passwordHash = await CredentialService.hashPassword(password, username)
    let lookup: unknown

    ;(db.user as unknown as { findFirst: (args: unknown) => Promise<unknown> }).findFirst = async (args) => {
      lookup = args
      return {
        id: 'user-1',
        username,
        email,
        passwordHash,
        isSuspended: false,
        sessionVersion: 1,
      }
    }

    const result = await AuthService.login(email, password)

    expect(lookup).toEqual({
      where: {
        OR: [
          { username: email },
          { email },
        ],
      },
    })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.user.username).toBe(username)
      expect(result.user.email).toBe(email)
      expect(result.token).toBeTruthy()
    }
  })

  it('continues to allow login with a username', async () => {
    const username = 'tracker_member'
    const email = 'member@example.com'
    const password = 'AnotherSecurePassword123!'
    const passwordHash = await CredentialService.hashPassword(password, username)

    ;(db.user as unknown as { findFirst: (args: unknown) => Promise<unknown> }).findFirst = async () => ({
      id: 'user-2',
      username,
      email,
      passwordHash,
      isSuspended: false,
      sessionVersion: 0,
    })

    const result = await AuthService.login(username, password)

    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.user.username).toBe(username)
    }
  })
})
