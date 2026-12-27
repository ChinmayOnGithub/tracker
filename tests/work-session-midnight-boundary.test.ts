import { describe, expect, it } from 'bun:test'
import { zonedDateTimeToUTC } from '@/lib/dateUtils'
import { getWorkSessionDayBoundary, getWorkSessionElapsedSeconds } from '@/modules/work/utils/sessionDuration'

describe('work-session local midnight boundary', () => {
  it('resolves midnight in the user timezone instead of the server timezone', () => {
    const boundary = getWorkSessionDayBoundary('2026-12-27', 'Asia/Kolkata')
    expect(boundary.toISOString()).toBe('2026-12-27T18:30:00.000Z')
  })

  it('uses a 23-hour local day when daylight saving starts', () => {
    const dayStart = zonedDateTimeToUTC('2026-03-08', '00:00', 'America/New_York')
    const dayEnd = getWorkSessionDayBoundary('2026-03-08', 'America/New_York')
    expect(dayEnd.toISOString()).toBe('2026-03-09T04:00:00.000Z')
    expect(dayEnd.getTime() - dayStart.getTime()).toBe(23 * 60 * 60 * 1000)
  })

  it('uses a 25-hour local day when daylight saving ends', () => {
    const dayStart = zonedDateTimeToUTC('2026-11-01', '00:00', 'America/New_York')
    const dayEnd = getWorkSessionDayBoundary('2026-11-01', 'America/New_York')
    expect(dayEnd.toISOString()).toBe('2026-11-02T05:00:00.000Z')
    expect(dayEnd.getTime() - dayStart.getTime()).toBe(25 * 60 * 60 * 1000)
  })

  it('caps a stale active timer at its own local midnight', () => {
    const elapsed = getWorkSessionElapsedSeconds({
      date: '2026-12-27',
      status: 'ACTIVE',
      loggingMode: 'timer',
      startedAt: '2026-12-27T12:00:00.000Z',
      durationSeconds: 0,
      durationMinutes: 0,
    }, Date.parse('2026-12-29T12:00:00.000Z'), 'Asia/Kolkata')

    expect(elapsed).toBe(6 * 3600 + 30 * 60)
  })
})
