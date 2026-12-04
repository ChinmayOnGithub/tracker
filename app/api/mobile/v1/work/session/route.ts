import { apiSuccess, apiError } from '@/lib/api-response'
import { AuthService } from '@/lib/services/AuthService'
import { WorkSessionService } from '@/modules/work/services/WorkSessionService'
import {
  getWorkSessionElapsedSeconds,
  reconcileWorkSessionState,
  type WorkSessionDurationInput,
} from '@/modules/work/utils/sessionDuration'
import { db } from '@/lib/db'
import { getWeekDates } from '@/lib/recurrence'
import { z } from 'zod'

function formatSessionWithServerState<
  T extends WorkSessionDurationInput & {
    id: string
    userId: string
    date: string
    mode: string
    durationMinutes: number
    durationSeconds: number
    loggingMode: string
    manualMinutes: number
    endedAt: Date | null
    activityLog?: unknown
  },
>(ws: T, nowMs: number) {
  const reconciled = reconcileWorkSessionState(ws)
  const elapsedSeconds = getWorkSessionElapsedSeconds(ws, nowMs)
  const { activityLog: _activityLog, ...rest } = ws
  return {
    ...rest,
    status: reconciled.status,
    startedAt: reconciled.startedAt,
    elapsedSeconds,
  }
}

const startOrManualSchema = z.object({
  action: z.enum(['start', 'manual']),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
  mode: z.enum(['office', 'wfh']).default('office'),
  inTime: z.string().optional(),
  durationMinutes: z.number().int().min(1).optional(),
})

const patchSchema = z.object({
  id: z.string().min(1, 'Session ID is required'),
  action: z.enum(['pause', 'resume', 'finish', 'update']),
  mode: z.enum(['office', 'wfh']).optional(),
  durationMinutes: z.number().int().min(0).optional(),
})

export async function GET(request: Request) {
  try {
    const user = await AuthService.resolveAuthFromRequest(request)
    if (!user) {
      return apiError('UNAUTHENTICATED', 'Missing or invalid session token', 401)
    }

    const { searchParams } = new URL(request.url)
    const date = searchParams.get('date') || new Date().toISOString().slice(0, 10)
    const startDate = searchParams.get('startDate')
    const endDate = searchParams.get('endDate')

    const [workHoursSetting, generalSetting] = await Promise.all([
      db.userSetting.findUnique({
        where: { userId_module: { userId: user.id, module: 'WORK_HOURS' } },
      }),
      db.userSetting.findUnique({
        where: { userId_module: { userId: user.id, module: 'GENERAL' } },
      }),
    ])
    const workHoursCfg = workHoursSetting?.config as { weeklyGoal?: number; startOfWeek?: string } | null
    const generalCfg = generalSetting?.config as { weekStartDay?: 'monday' | 'sunday' } | null
    const weeklyGoal = typeof workHoursCfg?.weeklyGoal === 'number' ? workHoursCfg.weeklyGoal : 27
    const rawWeekStart = workHoursCfg?.startOfWeek ?? generalCfg?.weekStartDay
    const weekStartDay: 'monday' | 'sunday' = rawWeekStart === 'sunday' ? 'sunday' : 'monday'

    const weekDates = getWeekDates(date, weekStartDay)

    const [activeCandidates, rawSessionsForDate, rawWeekSessions, rawRangeSessions] = await Promise.all([
      db.workSession.findMany({
        where: {
          userId: user.id,
          status: { in: ['ACTIVE', 'PAUSED'] },
          deletedAt: null,
        },
        include: { activityLog: { select: { payload: true } } },
        orderBy: { updatedAt: 'desc' },
      }),
      db.workSession.findMany({
        where: {
          userId: user.id,
          date,
          deletedAt: null,
        },
        include: { activityLog: { select: { payload: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      db.workSession.findMany({
        where: {
          userId: user.id,
          date: { in: weekDates },
          deletedAt: null,
        },
        include: { activityLog: { select: { payload: true } } },
        orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      }),
      startDate && endDate
        ? db.workSession.findMany({
            where: {
              userId: user.id,
              date: { gte: startDate, lte: endDate },
              deletedAt: null,
            },
            include: { activityLog: { select: { payload: true } } },
            orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
          })
        : Promise.resolve([]),
    ])

    const now = Date.now()

    const normalizedActiveCandidates = activeCandidates
      .map((ws) => formatSessionWithServerState(ws, now))
      .filter((ws) => ws.status === 'ACTIVE' || ws.status === 'PAUSED')

    const activeSession =
      normalizedActiveCandidates.find((ws) => ws.status === 'ACTIVE') ||
      normalizedActiveCandidates[0] ||
      null

    const sessionsForDate = rawSessionsForDate.map((ws) => formatSessionWithServerState(ws, now))
    const sessionForDate =
      sessionsForDate.find((ws) => ws.status === 'ACTIVE') ||
      sessionsForDate.find((ws) => ws.status === 'PAUSED') ||
      sessionsForDate[sessionsForDate.length - 1] ||
      null

    const weekSessions = rawWeekSessions.map((ws) => formatSessionWithServerState(ws, now))
    const rangeSessions = rawRangeSessions.map((ws) => formatSessionWithServerState(ws, now))

    // Compute weekly hours with 2 decimal precision from reconciled sessions
    let weeklyOfficeSec = 0
    let weeklyWfhSec = 0

    for (const ws of weekSessions) {
      if (ws.mode === 'office') {
        weeklyOfficeSec += ws.elapsedSeconds
      } else {
        weeklyWfhSec += ws.elapsedSeconds
      }
    }

    const weeklyOfficeHours = parseFloat((weeklyOfficeSec / 3600).toFixed(2))
    const weeklyWfhHours = parseFloat((weeklyWfhSec / 3600).toFixed(2))
    const weeklyTotalHours = parseFloat(((weeklyOfficeSec + weeklyWfhSec) / 3600).toFixed(2))

    return apiSuccess({
      activeSession,
      sessionForDate,
      sessionsForDate,
      weekDates,
      weekStartDay,
      weekSessions,
      rangeSessions,
      weeklyTotalHours,
      weeklyOfficeHours,
      weeklyWfhHours,
      weeklyGoal,
      serverNow: new Date(now).toISOString(),
    })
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

    const { action, date, mode, inTime, durationMinutes } = parsed.data

    if (action === 'manual') {
      if (durationMinutes === undefined) {
        return apiError('VALIDATION_ERROR', 'durationMinutes is required for manual sessions', 400)
      }
      const session = await WorkSessionService.createManualSession({
        userId: user.id,
        date,
        mode,
        durationMinutes,
      })
      return apiSuccess({ session })
    }

    const session = await WorkSessionService.startSession(
      user.id,
      date,
      mode,
      undefined,
      inTime
    )
    return apiSuccess({ session })
  } catch (error) {
    console.error('[MobileWorkSession POST] Internal error:', error)
    const message = error instanceof Error ? error.message : 'Failed to create work session'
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

    const { id, action, mode, durationMinutes } = parsed.data

    let session: unknown
    if (action === 'pause') {
      session = await WorkSessionService.pauseSession(user.id, id)
    } else if (action === 'resume') {
      session = await WorkSessionService.resumeSession(user.id, id)
    } else if (action === 'finish') {
      session = await WorkSessionService.finishSession(user.id, id)
    } else if (action === 'update') {
      session = await WorkSessionService.updateSession(user.id, id, {
        mode,
        durationMinutes,
      })
    }

    return apiSuccess({ session })
  } catch (error) {
    console.error('[MobileWorkSession PATCH] Internal error:', error)
    const message = error instanceof Error ? error.message : 'Failed to update work session'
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
    if (!id) {
      return apiError('VALIDATION_ERROR', 'Session ID query parameter is required', 400)
    }

    await WorkSessionService.deleteSession(user.id, id)
    return apiSuccess({ deleted: true })
  } catch (error) {
    console.error('[MobileWorkSession DELETE] Internal error:', error)
    const message = error instanceof Error ? error.message : 'Failed to delete work session'
    return apiError('INTERNAL_ERROR', message, 500)
  }
}
