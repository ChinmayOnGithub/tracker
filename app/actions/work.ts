'use server'

import { revalidatePath } from 'next/cache'
import { requireAuth } from '@/lib/auth-guards'
import { WorkSessionService } from '@/modules/work/services/WorkSessionService'

export async function getWorkSessionSummaryAction(date: string, timeZone = 'UTC') {
  try {
    const user = await requireAuth()
    const summary = await WorkSessionService.getSessionSummary(user.id, date, undefined, undefined, timeZone)
    return { success: true as const, summary }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to load work summary'
    return { success: false as const, error: message }
  }
}

export async function startWorkSessionAction(params: {
  id?: string
  date: string
  mode: 'office' | 'wfh'
  inTime?: string
  timeZone?: string
}) {
  try {
    const user = await requireAuth()
    const session = await WorkSessionService.startSession(
      user.id,
      params.date,
      params.mode,
      params.id,
      params.inTime,
      params.timeZone
    )
    revalidatePath('/')
    return { success: true as const, session }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to start work session'
    return { success: false as const, error: message }
  }
}

export async function pauseWorkSessionAction(id: string, expectedVersion?: number, timeZone = 'UTC') {
  try {
    const user = await requireAuth()
    const session = await WorkSessionService.pauseSession(user.id, id, expectedVersion, timeZone)
    revalidatePath('/')
    return { success: true as const, session }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to pause work session'
    return { success: false as const, error: message }
  }
}

export async function resumeWorkSessionAction(id: string, expectedVersion?: number, timeZone = 'UTC') {
  try {
    const user = await requireAuth()
    const session = await WorkSessionService.resumeSession(user.id, id, expectedVersion, timeZone)
    revalidatePath('/')
    return { success: true as const, session }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to resume work session'
    return { success: false as const, error: message }
  }
}

export async function finishWorkSessionAction(id: string, expectedVersion?: number, timeZone?: string, finishedAtIso?: string) {
  try {
    const user = await requireAuth()
    const finishedAt = finishedAtIso ? new Date(finishedAtIso) : undefined
    if (finishedAtIso && !Number.isFinite(finishedAt?.getTime())) {
      return { success: false as const, error: 'Invalid finish timestamp.' }
    }
    const session = await WorkSessionService.finishSession(user.id, id, expectedVersion, timeZone || 'UTC', finishedAt)
    return { success: true as const, session }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to finish work session'
    return { success: false as const, error: message }
  }
}

export async function logManualWorkSessionAction(params: {
  id?: string
  date: string
  mode: 'office' | 'wfh'
  durationMinutes: number
}) {
  try {
    const user = await requireAuth()
    const session = await WorkSessionService.createManualSession({
      id: params.id,
      userId: user.id,
      date: params.date,
      mode: params.mode,
      durationMinutes: params.durationMinutes,
    })
    revalidatePath('/')
    return { success: true as const, session }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to log manual session'
    return { success: false as const, error: message }
  }
}

export async function updateWorkSessionAction(
  id: string,
  updates: {
    mode?: 'office' | 'wfh'
    loggingMode?: 'timer' | 'manual'
    durationMinutes?: number
    inTime?: string | null
    outTime?: string | null
    timeZone?: string
  },
  expectedVersion?: number
) {
  try {
    const user = await requireAuth()
    const session = await WorkSessionService.updateSession(user.id, id, updates, expectedVersion)
    return { success: true as const, session }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to update work session'
    return { success: false as const, error: message }
  }
}

export async function deleteWorkSessionAction(id: string, expectedVersion?: number) {
  try {
    const user = await requireAuth()
    await WorkSessionService.deleteSession(user.id, id, expectedVersion)
    revalidatePath('/')
    return { success: true as const }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to delete work session'
    return { success: false as const, error: message }
  }
}
