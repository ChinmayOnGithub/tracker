import { db } from '@/lib/db'
import { CredentialService } from './CredentialService'
import { SessionService } from './SessionService'
import { AuthorizationService, AuthenticatedUser } from './AuthorizationService'
import { DefaultActivitiesService } from './DefaultActivitiesService'
import { OnboardingService } from './OnboardingService'

export type { AuthenticatedUser } from './AuthorizationService'

export type LoginResult =
  | { success: true; user: AuthenticatedUser; token: string; requiresPasswordMigration?: boolean }
  | { success: false; error: string }

export type RegisterResult =
  | { success: true; user: { id: string; username: string }; token: string }
  | { success: false; error: string }
 
export const hashPin = CredentialService.hashLegacyPin
export const legacyHashPin = CredentialService.legacyHashPin
export const hashPassword = CredentialService.hashPassword
export const verifyPassword = CredentialService.verifyPassword

export class AuthService {
  // Expose credential helper delegations for backward compatibility
  public static hashPassword = CredentialService.hashPassword
  public static verifyPassword = CredentialService.verifyPassword
  public static hashPin = CredentialService.hashLegacyPin
  public static legacyHashPin = CredentialService.legacyHashPin
  public static validatePassword = CredentialService.validatePassword
  public static checkRateLimit = CredentialService.checkRateLimit
  public static recordFailedAttempt = CredentialService.recordFailedAttempt
  public static clearRateLimit = CredentialService.clearRateLimit

  /**
   * Canonical login flow: validates credentials, enforces rate limiting, checks legacy PIN migration.
   */
  public static async login(
    usernameInput: string,
    secret: string
  ): Promise<LoginResult> {
    const username = usernameInput.trim().toLowerCase()
    if (!username) {
      return { success: false, error: 'Username is required.' }
    }
    if (!secret) {
      return { success: false, error: 'Password or PIN is required.' }
    }

    // Check rate limit
    const rateCheck = CredentialService.checkRateLimit(username)
    if (!rateCheck.allowed) {
      return {
        success: false,
        error: `Too many failed login attempts. Please wait ${rateCheck.waitSeconds} seconds before trying again.`,
      }
    }

    // The login form accepts either username or email. Resolve both identifiers
    // case-insensitively, then use the canonical username for password hashing.
    const user = await db.user.findFirst({
      where: {
        OR: [
          { username },
          { email: { equals: username, mode: 'insensitive' } },
        ],
      },
    })

    if (!user) {
      CredentialService.recordFailedAttempt(username)
      return { success: false, error: 'Incorrect username or password.' }
    }

    if (!user.passwordHash) {
      return {
        success: false,
        error: 'You need to login with Google as password login is not setup for you.',
      }
    }

    let isMatch = false
    let isLegacyPinMatch = false

    // 1. If stored hash is modern scrypt hash
    if (user.passwordHash.startsWith('scrypt:')) {
      isMatch = await CredentialService.verifyPassword(secret, user.username, user.passwordHash)
    } else {
      // 2. Stored hash is PBKDF2 legacy PIN hash
      const pinHash = CredentialService.hashLegacyPin(secret, user.username)
      if (user.passwordHash === pinHash) {
        isMatch = true
        isLegacyPinMatch = true
      } else if (user.username === 'admin') {
        const legacyHash = CredentialService.legacyHashPin(secret)
        if (user.passwordHash === legacyHash) {
          isMatch = true
          isLegacyPinMatch = true
        }
      }
    }

    if (user.isSuspended) {
      return { success: false, error: 'This account has been suspended.' }
    }

    if (!isMatch) {
      CredentialService.recordFailedAttempt(username)
      return { success: false, error: 'Incorrect username or password.' }
    }

    // Successful login clears rate limit counter
    CredentialService.clearRateLimit(username)

    const token = SessionService.signSession(user.id, user.username, user.sessionVersion)
    const isOwner = AuthorizationService.isOwner(user)

    return {
      success: true,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        isOwner,
      },
      token,
      requiresPasswordMigration: isLegacyPinMatch,
    }
  }

  /**
   * Compatibility alias for verifyCredentials.
   */
  public static async verifyCredentials(usernameInput: string, secret: string): Promise<LoginResult> {
    return this.login(usernameInput, secret)
  }

  /**
   * Canonical user registration flow. Creates user and default starter activities transactionally.
   */
  public static async register(
    usernameInput: string,
    secret: string
  ): Promise<RegisterResult> {
    const username = usernameInput.trim().toLowerCase()
    if (!username || username.length < 2) {
      return { success: false, error: 'Username must be at least 2 characters.' }
    }

    const passCheck = CredentialService.validatePassword(secret)
    if (!passCheck.valid) {
      return { success: false, error: passCheck.error || 'Invalid password' }
    }

    // Check if username already exists
    const existing = await db.user.findUnique({
      where: { username }
    })

    if (existing) {
      return { success: false, error: 'Username is already taken.' }
    }

    const passwordHash = await CredentialService.hashPassword(secret, username)
    const newUser = await db.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: {
          username,
          passwordHash,
        }
      })

      // Create default starter activities for new users
      await DefaultActivitiesService.seedDefaultActivities(u.id, tx)

      return u
    })

    await OnboardingService.initialize(newUser.id)

    const token = SessionService.signSession(newUser.id, newUser.username, newUser.sessionVersion)

    return {
      success: true,
      user: { id: newUser.id, username: newUser.username },
      token,
    }
  }

  /**
   * Migration helper: upgrades an authenticated user's credentials from legacy PIN to scrypt password.
   */
  public static async migratePinToPassword(
    userId: string,
    newPassword: string
  ): Promise<{ success: boolean; error?: string }> {
    const passCheck = CredentialService.validatePassword(newPassword)
    if (!passCheck.valid) {
      return { success: false, error: passCheck.error }
    }

    const user = await db.user.findUnique({
      where: { id: userId }
    })

    if (!user) {
      return { success: false, error: 'User not found' }
    }

    const passwordHash = await CredentialService.hashPassword(newPassword, user.username)
    await db.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        sessionVersion: { increment: 1 }
      }
    })

    return { success: true }
  }

  /**
   * Revokes all active sessions for a user by incrementing their sessionVersion.
   */
  public static async revokeAllSessions(userId: string): Promise<void> {
    await db.user.update({
      where: { id: userId },
      data: {
        sessionVersion: { increment: 1 }
      }
    })
  }

  /**
   * Delegates token-based user resolution to SessionService.
   */
  public static async resolveUserFromToken(token: string | null | undefined): Promise<AuthenticatedUser | null> {
    return SessionService.resolveUserFromToken(token)
  }

  /**
   * Delegates request-based user resolution to SessionService.
   */
  public static async resolveAuthFromRequest(request: Request): Promise<AuthenticatedUser | null> {
    return SessionService.resolveAuthFromRequest(request)
  }

  /**
   * Invalidates active session and clears session cookie.
   */
  public static async logout(): Promise<void> {
    await SessionService.invalidateSession()
  }

  /**
   * Looks up a user by identifier (email or username) for password reset.
   * Enumeration-safe: the caller should always return the same generic response
   * regardless of whether the user is found.
   */
  public static async findUserForPasswordReset(
    identifier: string
  ): Promise<{ id: string; username: string; email: string | null } | null> {
    const normalized = identifier.trim().toLowerCase()
    return db.user.findFirst({
      where: { OR: [{ username: normalized }, { email: normalized }] },
      select: { id: true, username: true, email: true }
    })
  }

  /**
   * Creates a new password reset token for the given user and invalidates previous ones.
   */
  public static async createPasswordResetToken(userId: string): Promise<string> {
    // Invalidate previous outstanding tokens for this user
    await db.passwordResetToken.updateMany({
      where: { userId, usedAt: null },
      data: { usedAt: new Date() }
    })

    const crypto = await import('crypto')
    const rawToken = crypto.randomBytes(32).toString('hex')
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex')
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000) // 30 minutes

    await db.passwordResetToken.create({
      data: { userId, tokenHash, expiresAt }
    })

    return rawToken
  }

  /**
   * Invalidates a reset token when delivery fails so no unusable link remains active.
   * Only the SHA-256 hash is queried; the raw token is never stored.
   */
  public static async invalidatePasswordResetToken(rawToken: string): Promise<void> {
    const crypto = await import('crypto')
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex')
    await db.passwordResetToken.updateMany({
      where: { tokenHash, usedAt: null },
      data: { usedAt: new Date() }
    })
  }

  /**
   * Validates and atomically consumes a password reset token, then updates the password.
   */
  public static async consumePasswordResetToken(
    rawToken: string,
    newPassword: string
  ): Promise<{ success: boolean; error?: string }> {
    const crypto = await import('crypto')
    const tokenHash = crypto.createHash('sha256').update(rawToken.trim()).digest('hex')

    return db.$transaction(async (tx) => {
      const now = new Date()
      const tokenRecord = await tx.passwordResetToken.findFirst({
        where: { tokenHash, usedAt: null, expiresAt: { gt: now } },
        include: { user: true }
      })

      if (!tokenRecord || !tokenRecord.user) {
        return { success: false, error: 'Invalid or expired password reset link. Please request a new one.' }
      }

      const updateResult = await tx.passwordResetToken.updateMany({
        where: { id: tokenRecord.id, usedAt: null },
        data: { usedAt: now }
      })

      if (updateResult.count !== 1) {
        return { success: false, error: 'This password reset link has already been used.' }
      }

      const newHash = await CredentialService.hashPassword(newPassword, tokenRecord.user.username)

      await tx.user.update({
        where: { id: tokenRecord.userId },
        data: { passwordHash: newHash, sessionVersion: { increment: 1 } }
      })

      return { success: true }
    })
  }
}
