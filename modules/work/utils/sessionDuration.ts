import { addUTCDays, zonedDateTimeToUTC } from '@/lib/dateUtils'

export interface WorkSessionDurationInput {
  date?: string
  status?: string | null
  startedAt?: Date | string | null
  endedAt?: Date | string | null
  durationSeconds?: number | null
  durationMinutes?: number | null
  loggingMode?: string | null
  activityLog?: {
    payload?: unknown
  } | null
}

export type ReconciledWorkSessionStatus = 'ACTIVE' | 'PAUSED' | 'COMPLETED'

/** Resolve the next local midnight as a UTC instant, including DST transitions. */
export function getWorkSessionDayBoundary(date: string, timeZone = 'UTC'): Date {
  return zonedDateTimeToUTC(addUTCDays(date, 1), '00:00', timeZone)
}

export function reconcileWorkSessionState(ws: WorkSessionDurationInput): {
  status: ReconciledWorkSessionStatus
  startedAt: Date | string | null
} {
  const payload =
    ws.activityLog &&
    typeof ws.activityLog === 'object' &&
    ws.activityLog.payload &&
    typeof ws.activityLog.payload === 'object'
      ? (ws.activityLog.payload as Record<string, unknown>)
      : null

  const logSessionState =
    typeof payload?.sessionState === 'string' ? payload.sessionState.toLowerCase() : null
  const rawStatus = typeof ws.status === 'string' ? ws.status.toUpperCase() : ''

  if (
    ws.loggingMode === 'manual' ||
    ws.endedAt !== null && ws.endedAt !== undefined ||
    rawStatus === 'COMPLETED' ||
    logSessionState === 'completed'
  ) {
    return { status: 'COMPLETED', startedAt: null }
  }

  if (rawStatus === 'PAUSED' || logSessionState === 'paused') {
    return { status: 'PAUSED', startedAt: null }
  }

  return {
    status: 'ACTIVE',
    startedAt: ws.startedAt ?? null,
  }
}

export function getWorkSessionElapsedSeconds(
  ws: WorkSessionDurationInput,
  nowMs: number = Date.now(),
  timeZone?: string
): number {
  const storedSeconds =
    typeof ws.durationSeconds === 'number' && ws.durationSeconds > 0
      ? ws.durationSeconds
      : (ws.durationMinutes || 0) * 60

  const reconciled = reconcileWorkSessionState(ws)
  if (reconciled.status !== 'ACTIVE' || !reconciled.startedAt) {
    return Math.max(0, storedSeconds)
  }

  const startMs = new Date(reconciled.startedAt).getTime()
  if (!Number.isFinite(startMs)) {
    return Math.max(0, storedSeconds)
  }

  // Never let an active timer accrue beyond the local calendar day it belongs to.
  const dayEndMs = ws.date && timeZone ? getWorkSessionDayBoundary(ws.date, timeZone).getTime() : nowMs
  const effectiveEndMs = Math.min(nowMs, dayEndMs)
  const liveSeconds = Math.max(0, Math.floor((effectiveEndMs - startMs) / 1000))
  return Math.max(0, storedSeconds) + liveSeconds
}

export function getWorkedHoursByDate<T extends WorkSessionDurationInput & { date: string }>(
  sessions: T[],
  nowMs: number = Date.now(),
  timeZone?: string
): Map<string, number> {
  const secondsByDate = new Map<string, number>()
  for (const session of sessions) {
    const prev = secondsByDate.get(session.date) ?? 0
    secondsByDate.set(session.date, prev + getWorkSessionElapsedSeconds(session, nowMs, timeZone))
  }

  const hoursByDate = new Map<string, number>()
  for (const [date, seconds] of secondsByDate.entries()) {
    hoursByDate.set(date, parseFloat((seconds / 3600).toFixed(2)))
  }
  return hoursByDate
}
