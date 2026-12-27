import { apiSuccess, apiError } from '@/lib/api-response'
import { AuthService } from '@/lib/services/AuthService'
import { db } from '@/lib/db'
import { Prisma } from '@prisma/client'
import { z } from 'zod'

// -----------------------------------------------------------------------
// Canonical Mobile Settings Contract
// Mirrors the server-authoritative keys used by SettingsPanel.tsx:
//   APPEARANCE  → { accent, fontSize, rounded, animations }
//   WORK_HOURS  → { weeklyGoal }
// -----------------------------------------------------------------------

export interface TrackerMobileSettings {
  appearance: {
    accent: string         // e.g. 'coral' | 'sky' | 'violet' …
    fontSize: string       // 'sm' | 'md' | 'lg'
    rounded: string        // 'none' | 'sm' | 'md' | 'lg'
    animations: string     // 'on' | 'off'
    timeFormat: '12h' | '24h'
  }
  workHours: {
    weeklyGoal: number     // target work hours per week (0–168)
    startOfWeek: string    // 'monday' | 'sunday'
    workingHoursStart: string // 'HH:MM' e.g. '09:00'
    workingHoursEnd: string   // 'HH:MM' e.g. '18:00'
  }
}

// Defaults – used when no server record exists yet.
const SETTINGS_DEFAULTS: TrackerMobileSettings = {
  appearance: {
    accent: 'coral',
    fontSize: 'md',
    rounded: 'md',
    animations: 'on',
    timeFormat: '24h',
  },
  workHours: {
    weeklyGoal: 40,
    startOfWeek: 'monday',
    workingHoursStart: '09:00',
    workingHoursEnd: '18:00',
  },
}

// -----------------------------------------------------------------------
// Validation schema for PATCH
// -----------------------------------------------------------------------
const appearancePatchSchema = z
  .object({
    accent: z.string().min(1).max(64).optional(),
    fontSize: z.enum(['sm', 'md', 'lg']).optional(),
    rounded: z.enum(['none', 'sm', 'md', 'lg']).optional(),
    animations: z.enum(['on', 'off']).optional(),
    timeFormat: z.enum(['12h', '24h']).optional(),
  })
  .strict()

const workHoursPatchSchema = z
  .object({
    weeklyGoal: z.number().finite().min(0).max(168).optional(),
    startOfWeek: z.enum(['monday', 'sunday']).optional(),
    workingHoursStart: z
      .string()
      .regex(/^\d{2}:\d{2}$/, 'workingHoursStart must be HH:MM')
      .optional(),
    workingHoursEnd: z
      .string()
      .regex(/^\d{2}:\d{2}$/, 'workingHoursEnd must be HH:MM')
      .optional(),
  })
  .strict()

const settingsPatchSchema = z
  .object({
    appearance: appearancePatchSchema.optional(),
    workHours: workHoursPatchSchema.optional(),
  })
  .strict()

// -----------------------------------------------------------------------
// Helper: load canonical settings for a user from UserSetting rows
// -----------------------------------------------------------------------
async function loadSettings(userId: string): Promise<TrackerMobileSettings> {
  const rows = await db.userSetting.findMany({
    where: {
      userId,
      module: { in: ['APPEARANCE', 'WORK_HOURS'] },
    },
  })

  const appearanceRow = rows.find((r) => r.module === 'APPEARANCE')
  const workHoursRow = rows.find((r) => r.module === 'WORK_HOURS')

  const appearance = appearanceRow?.config as Record<string, unknown> | null
  const workHours = workHoursRow?.config as Record<string, unknown> | null

  return {
    appearance: {
      accent:
        typeof appearance?.accent === 'string'
          ? appearance.accent
          : SETTINGS_DEFAULTS.appearance.accent,
      fontSize:
        typeof appearance?.fontSize === 'string'
          ? appearance.fontSize
          : SETTINGS_DEFAULTS.appearance.fontSize,
      rounded:
        typeof appearance?.rounded === 'string'
          ? appearance.rounded
          : SETTINGS_DEFAULTS.appearance.rounded,
      animations:
        typeof appearance?.animations === 'string'
          ? appearance.animations
          : SETTINGS_DEFAULTS.appearance.animations,
      timeFormat: appearance?.timeFormat === '12h' ? '12h' : '24h',
    },
    workHours: {
      weeklyGoal:
        typeof workHours?.weeklyGoal === 'number'
          ? workHours.weeklyGoal
          : SETTINGS_DEFAULTS.workHours.weeklyGoal,
      startOfWeek:
        typeof workHours?.startOfWeek === 'string'
          ? workHours.startOfWeek
          : SETTINGS_DEFAULTS.workHours.startOfWeek,
      workingHoursStart:
        typeof workHours?.workingHoursStart === 'string'
          ? workHours.workingHoursStart
          : SETTINGS_DEFAULTS.workHours.workingHoursStart,
      workingHoursEnd:
        typeof workHours?.workingHoursEnd === 'string'
          ? workHours.workingHoursEnd
          : SETTINGS_DEFAULTS.workHours.workingHoursEnd,
    },
  }
}

// -----------------------------------------------------------------------
// GET /api/mobile/v1/settings
// -----------------------------------------------------------------------
export async function GET(request: Request) {
  try {
    const user = await AuthService.resolveAuthFromRequest(request)
    if (!user) {
      return apiError('UNAUTHENTICATED', 'Missing or invalid session token', 401)
    }

    const settings = await loadSettings(user.id)
    return apiSuccess({ settings })
  } catch (error) {
    console.error('[MobileSettings GET] Internal error:', error)
    return apiError('INTERNAL_ERROR', 'Failed to retrieve settings', 500)
  }
}

// -----------------------------------------------------------------------
// PATCH /api/mobile/v1/settings
// Accepts partial updates; merges with existing server values.
// -----------------------------------------------------------------------
export async function PATCH(request: Request) {
  try {
    const user = await AuthService.resolveAuthFromRequest(request)
    if (!user) {
      return apiError('UNAUTHENTICATED', 'Missing or invalid session token', 401)
    }

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return apiError('VALIDATION_ERROR', 'Invalid JSON payload', 400)
    }

    const parsed = settingsPatchSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => i.message).join('; '),
        400
      )
    }

    const { appearance, workHours } = parsed.data

    if (appearance) {
      const existing = await db.userSetting.findUnique({
        where: { userId_module: { userId: user.id, module: 'APPEARANCE' } },
      })
      const existingConfig = (existing?.config as Record<string, unknown>) ?? {}
      const merged = { ...existingConfig, ...appearance }
      await db.userSetting.upsert({
        where: { userId_module: { userId: user.id, module: 'APPEARANCE' } },
        update: { config: merged as Prisma.InputJsonValue },
        create: { userId: user.id, module: 'APPEARANCE', config: merged as Prisma.InputJsonValue },
      })
    }

    if (workHours) {
      const existing = await db.userSetting.findUnique({
        where: { userId_module: { userId: user.id, module: 'WORK_HOURS' } },
      })
      const existingConfig = (existing?.config as Record<string, unknown>) ?? {}
      const merged = { ...existingConfig, ...workHours }
      await db.userSetting.upsert({
        where: { userId_module: { userId: user.id, module: 'WORK_HOURS' } },
        update: { config: merged as Prisma.InputJsonValue },
        create: { userId: user.id, module: 'WORK_HOURS', config: merged as Prisma.InputJsonValue },
      })
    }

    const settings = await loadSettings(user.id)
    return apiSuccess({ settings })
  } catch (error) {
    console.error('[MobileSettings PATCH] Internal error:', error)
    return apiError('INTERNAL_ERROR', 'Failed to update settings', 500)
  }
}
