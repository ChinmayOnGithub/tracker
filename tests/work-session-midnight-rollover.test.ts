import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { db } from '@/lib/db'
import { ActivityService } from '@/lib/services/ActivityService'
import { WorkSessionService } from '@/modules/work/services/WorkSessionService'

describe('work-session midnight rollover transaction', () => {
  const originalFindFirst = db.workSession.findFirst
  const originalTransaction = db.$transaction
  const originalLogActivity = ActivityService.logActivity

  const now = new Date('2026-12-27T18:30:00.000Z') // 00:00 Asia/Kolkata on Dec 28
  const oldSession = {
    id: 'old-session',
    userId: 'rollover-user',
    date: '2026-12-27',
    mode: 'office',
    status: 'ACTIVE',
    loggingMode: 'timer',
    startedAt: new Date('2026-12-27T12:00:00.000Z'),
    endedAt: null,
    durationMinutes: 0,
    durationSeconds: 0,
    version: 2,
    deletedAt: null,
    updatedAt: new Date('2026-12-27T12:00:00.000Z'),
  }
  const oldLog = {
    id: 'old-log',
    userId: 'rollover-user',
    activityId: 'work-template',
    payload: { sessionState: 'running', currentSegmentStartedAt: '2026-12-27T12:00:00.000Z' },
    deletedAt: null,
  }

  let updatedSession: Record<string, unknown>
  let createdSession: Record<string, unknown> | null
  let activityCalls: Array<Record<string, unknown>>

  beforeEach(() => {
    updatedSession = { ...oldSession }
    createdSession = null
    activityCalls = []

    db.workSession.findFirst = mock(async () => ({ id: oldSession.id })) as unknown as typeof db.workSession.findFirst
    ActivityService.logActivity = mock(async (params: Record<string, unknown>) => {
      activityCalls.push(params)
      return {} as never
    }) as unknown as typeof ActivityService.logActivity

    db.$transaction = mock(async (callback: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        $executeRaw: async () => 1,
        workSession: {
          findMany: async () => [{ ...oldSession, activityLog: oldLog }],
          findFirst: async () => null,
          update: async ({ data }: { data: Record<string, unknown> }) => {
            updatedSession = { ...updatedSession, ...data }
            return updatedSession
          },
          create: async ({ data }: { data: Record<string, unknown> }) => {
            createdSession = { ...data, id: 'next-day-paused-session' }
            return createdSession
          },
        },
        activityLog: {
          findFirst: async ({ where }: { where: Record<string, unknown> }) =>
            where.workSessionId === oldSession.id ? oldLog : null,
        },
      }
      return callback(tx)
    }) as unknown as typeof db.$transaction
  })

  afterEach(() => {
    db.workSession.findFirst = originalFindFirst
    db.$transaction = originalTransaction
    ActivityService.logActivity = originalLogActivity
  })

  it('closes the prior day at local midnight and creates a paused next-day session', async () => {
    const result = await WorkSessionService.reconcileMidnightRollover(
      'rollover-user',
      'Asia/Kolkata',
      now,
    )

    expect(updatedSession.status).toBe('COMPLETED')
    expect((updatedSession.endedAt as Date).toISOString()).toBe('2026-12-27T18:30:00.000Z')
    expect(updatedSession.durationSeconds).toBe(6 * 3600 + 30 * 60)
    expect(createdSession?.date).toBe('2026-12-28')
    expect(createdSession?.status).toBe('PAUSED')
    expect(createdSession?.durationSeconds).toBe(0)
    expect(result.closedCount).toBe(1)
    expect(result.pausedSession).toEqual(createdSession)
    expect(activityCalls).toHaveLength(2)
  })
})
