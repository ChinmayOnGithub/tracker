import { describe, it, expect } from 'bun:test'
import {
  reconcileWorkSessionState,
  getWorkSessionElapsedSeconds,
  getWorkedHoursByDate,
} from '../modules/work/utils/sessionDuration'

describe('WorkSession Duration & State Reconciliation', () => {
  it('computes live elapsed seconds for an ACTIVE session', () => {
    const startMs = Date.UTC(2026, 11, 4, 9, 0, 0)
    const nowMs = Date.UTC(2026, 11, 4, 9, 30, 0) // +1800s

    const seconds = getWorkSessionElapsedSeconds(
      {
        status: 'ACTIVE',
        startedAt: new Date(startMs),
        endedAt: null,
        durationSeconds: 600,
        durationMinutes: 10,
        loggingMode: 'timer',
      },
      nowMs
    )

    expect(seconds).toBe(2400)
  })

  it('never adds live delta for PAUSED or COMPLETED sessions even if startedAt is still set', () => {
    const startMs = Date.UTC(2026, 11, 3, 9, 0, 0)
    const nowMs = Date.UTC(2026, 11, 4, 12, 0, 0)

    const completed = getWorkSessionElapsedSeconds(
      {
        status: 'COMPLETED',
        startedAt: new Date(startMs),
        endedAt: new Date(Date.UTC(2026, 11, 3, 17, 0, 0)),
        durationSeconds: 28800,
        durationMinutes: 480,
        loggingMode: 'timer',
      },
      nowMs
    )
    expect(completed).toBe(28800)

    const paused = getWorkSessionElapsedSeconds(
      {
        status: 'PAUSED',
        startedAt: new Date(startMs),
        endedAt: null,
        durationSeconds: 3600,
        durationMinutes: 60,
        loggingMode: 'timer',
      },
      nowMs
    )
    expect(paused).toBe(3600)
  })

  it('reconciles legacy Web sessions whose DB status stayed ACTIVE despite completed/manual state', () => {
    const startMs = Date.UTC(2026, 11, 2, 9, 0, 0)
    const nowMs = Date.UTC(2026, 11, 4, 12, 0, 0)

    const legacyCompletedWeb = {
      status: 'ACTIVE',
      startedAt: new Date(startMs),
      endedAt: null,
      durationSeconds: 14400,
      durationMinutes: 240,
      loggingMode: 'timer',
      activityLog: { payload: { sessionState: 'completed' } },
    }
    expect(reconcileWorkSessionState(legacyCompletedWeb)).toEqual({
      status: 'COMPLETED',
      startedAt: null,
    })
    expect(getWorkSessionElapsedSeconds(legacyCompletedWeb, nowMs)).toBe(14400)

    const legacyManual = {
      status: 'ACTIVE',
      startedAt: new Date(startMs),
      endedAt: null,
      durationSeconds: 10800,
      durationMinutes: 180,
      loggingMode: 'manual',
    }
    expect(reconcileWorkSessionState(legacyManual)).toEqual({
      status: 'COMPLETED',
      startedAt: null,
    })
    expect(getWorkSessionElapsedSeconds(legacyManual, nowMs)).toBe(10800)
  })

  it('sums multiple sessions on the same date into combined daily hours', () => {
    const map = getWorkedHoursByDate([
      {
        date: '2026-12-04',
        status: 'COMPLETED',
        startedAt: null,
        endedAt: null,
        durationSeconds: 14400, // 4h
        durationMinutes: 240,
        loggingMode: 'manual',
      },
      {
        date: '2026-12-04',
        status: 'COMPLETED',
        startedAt: null,
        endedAt: null,
        durationSeconds: 10800, // 3h
        durationMinutes: 180,
        loggingMode: 'manual',
      },
    ])

    expect(map.get('2026-12-04')).toBe(7)
  })
})
