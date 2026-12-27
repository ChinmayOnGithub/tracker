import { apiSuccess, apiError } from '@/lib/api-response'
import { AuthService } from '@/lib/services/AuthService'
import { WorkSessionConflictError, WorkSessionService } from '@/modules/work/services/WorkSessionService'
import { z } from 'zod'

const validTimeZone = (value: string) => {
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true } catch { return false }
}

const dateInTimeZone = (timeZone: string) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date())
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

const MAX_DAY_MINUTES = 24 * 60

const startOrManualSchema = z.object({
  id: z.string().uuid(),
  action: z.enum(['start', 'manual']),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
  mode: z.enum(['office', 'wfh']).default('office'),
  inTime: z.string().regex(/^([01]\\d|2[0-3]):[0-5]\\d$/).optional(),
  outTime: z.string().regex(/^([01]\\d|2[0-3]):[0-5]\\d$/).optional(),
  timeZone: z.string().refine(validTimeZone, 'timeZone must be a valid IANA timezone').optional(),
  durationMinutes: z.number().int().min(1).max(MAX_DAY_MINUTES).optional(),
})

const patchSchema = z.object({
  id: z.string().min(1, 'Session ID is required'),
  action: z.enum(['pause', 'resume', 'finish', 'update']),
  mode: z.enum(['office', 'wfh']).optional(),
  durationMinutes: z.number().int().min(0).max(MAX_DAY_MINUTES).optional(),
  inTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  outTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  expectedVersion: z.number().int().min(1),
  timeZone: z.string().refine(validTimeZone, 'timeZone must be a valid IANA timezone').optional(),
  finishedAt: z.string().datetime().optional(),
})

export async function GET(request: Request) {
  try {
    const user = await AuthService.resolveAuthFromRequest(request)
    if (!user) {
      return apiError('UNAUTHENTICATED', 'Missing or invalid session token', 401)
    }

    const { searchParams } = new URL(request.url)
    const timeZone = searchParams.get('timeZone') || 'UTC'
    if (!validTimeZone(timeZone)) return apiError('VALIDATION_ERROR', 'Invalid IANA timezone', 400)
    const date = searchParams.get('date') || dateInTimeZone(timeZone)
    const startDate = searchParams.get('startDate')
    const endDate = searchParams.get('endDate')

    const summary = await WorkSessionService.getSessionSummary(user.id, date, startDate, endDate, timeZone)
    return apiSuccess(summary)
  } catch (error) {
    console.error('[MobileWorkSession GET] Internal error:', error)
    return apiError('INTERNAL_ERROR', 'Failed to retrieve work session', 500)
  }
}

export async function POST(request: Request) {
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

    const parsed = startOrManualSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => i.message).join('; '),
        400
      )
    }

    const { id, action, date, mode, inTime, outTime, timeZone, durationMinutes } = parsed.data
    if (action === 'start' && inTime && !timeZone) {
      return apiError('VALIDATION_ERROR', 'timeZone is required for a backdated start time', 400)
    }

    if (action === 'manual') {
      if (date > dateInTimeZone(timeZone || 'UTC')) {
        return apiError('VALIDATION_ERROR', 'Manual work entries cannot be added for a future date.', 400)
      }
      const hasTimeRange = Boolean(inTime || outTime)
      if (hasTimeRange && (!inTime || !outTime || !timeZone)) {
        return apiError('VALIDATION_ERROR', 'Both inTime and outTime plus a valid timeZone are required for manual time-range entries', 400)
      }
      if (!hasTimeRange && durationMinutes === undefined) {
        return apiError('VALIDATION_ERROR', 'Provide either durationMinutes or both inTime and outTime', 400)
      }
      const session = await WorkSessionService.createManualSession({
        id,
        userId: user.id,
        date,
        mode,
        durationMinutes,
        inTime,
        outTime,
        timeZone,
      })
      return apiSuccess({ session })
    }

    const session = await WorkSessionService.startSession(
      user.id,
      date,
      mode,
      id,
      inTime,
      timeZone
    )
    return apiSuccess({ session })
  } catch (error) {
    console.error('[MobileWorkSession POST] Internal error:', error)
    const message = error instanceof Error ? error.message : 'Failed to create work session'
    if (error instanceof WorkSessionConflictError) return apiError('CONFLICT', message, 409)
    if (
      message.includes('24 hours') ||
      message.includes('Out time must be later') ||
      message.includes('same date') ||
      message.includes('Invalid')
    ) {
      return apiError('VALIDATION_ERROR', message, 400)
    }
    return apiError('INTERNAL_ERROR', message, 500)
  }
}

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

    const parsed = patchSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => i.message).join('; '),
        400
      )
    }

    const { id, action, mode, durationMinutes, inTime, outTime, expectedVersion, timeZone, finishedAt } = parsed.data

    let session: unknown
    if (action === 'pause') {
      session = await WorkSessionService.pauseSession(user.id, id, expectedVersion, timeZone || 'UTC')
    } else if (action === 'resume') {
      session = await WorkSessionService.resumeSession(user.id, id, expectedVersion, timeZone || 'UTC')
    } else if (action === 'finish') {
      session = await WorkSessionService.finishSession(user.id, id, expectedVersion, timeZone || 'UTC', finishedAt ? new Date(finishedAt) : undefined)
    } else if (action === 'update') {
      session = await WorkSessionService.updateSession(user.id, id, {
        mode,
        durationMinutes,
        inTime,
        outTime,
        timeZone,
      }, expectedVersion)
    }

    return apiSuccess({ session })
  } catch (error) {
    console.error('[MobileWorkSession PATCH] Internal error:', error)
    const message = error instanceof Error ? error.message : 'Failed to update work session'
    if (error instanceof WorkSessionConflictError) return apiError('CONFLICT', message, 409)
    if (
      message.includes('24 hours') ||
      message.includes('Out time must be later') ||
      message.includes('same date') ||
      message.includes('Invalid')
    ) {
      return apiError('VALIDATION_ERROR', message, 400)
    }
    return apiError('INTERNAL_ERROR', message, 500)
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await AuthService.resolveAuthFromRequest(request)
    if (!user) {
      return apiError('UNAUTHENTICATED', 'Missing or invalid session token', 401)
    }

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    const expectedVersionValue = searchParams.get('expectedVersion')
    const expectedVersion = expectedVersionValue ? Number(expectedVersionValue) : undefined
    if (!expectedVersionValue || !Number.isInteger(expectedVersion) || expectedVersion! < 1) {
      return apiError('VALIDATION_ERROR', 'expectedVersion must be a positive integer', 400)
    }
    if (!id) {
      return apiError('VALIDATION_ERROR', 'Session ID query parameter is required', 400)
    }

    await WorkSessionService.deleteSession(user.id, id, expectedVersion)
    return apiSuccess({ deleted: true })
  } catch (error) {
    console.error('[MobileWorkSession DELETE] Internal error:', error)
    const message = error instanceof Error ? error.message : 'Failed to delete work session'
    if (error instanceof WorkSessionConflictError) return apiError('CONFLICT', message, 409)
    if (
      message.includes('24 hours') ||
      message.includes('Out time must be later') ||
      message.includes('same date') ||
      message.includes('Invalid')
    ) {
      return apiError('VALIDATION_ERROR', message, 400)
    }
    return apiError('INTERNAL_ERROR', message, 500)
  }
}
