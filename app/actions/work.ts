'use server'

import { revalidatePath } from 'next/cache'
import { requireAuth } from '@/lib/auth-guards'
import { WorkSessionService } from '@/modules/work/services/WorkSessionService'

export async function getWorkSessionSummaryAction(date: string) {
  try {
    const user = await requireAuth()
    const summary = await WorkSessionService.getSessionSummary(user.id, date)
    return { success: true as const, summary }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to load work summary'
    return { success: false as const, error: message }
  }
}

export async function startWorkSessionAction(params: {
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
      undefined,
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

export async function pauseWorkSessionAction(id: string) {
  try {
    const user = await requireAuth()
    const session = await WorkSessionService.pauseSession(user.id, id)
    revalidatePath('/')
    return { success: true as const, session }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to pause work session'
    return { success: false as const, error: message }
  }
}

export async function resumeWorkSessionAction(id: string) {
  try {
    const user = await requireAuth()
    const session = await WorkSessionService.resumeSession(user.id, id)
    revalidatePath('/')
    return { success: true as const, session }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to resume work session'
    return { success: false as const, error: message }
  }
}

export async function finishWorkSessionAction(id: string) {
  try {
    const user = await requireAuth()
    const session = await WorkSessionService.finishSession(user.id, id)
    revalidatePath('/')
    return { success: true as const, session }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to finish work session'
    return { success: false as const, error: message }
  }
}

export async function logManualWorkSessionAction(params: {
  date: string
  mode: 'office' | 'wfh'
  durationMinutes: number
}) {
  try {
    const user = await requireAuth()
    const session = await WorkSessionService.createManualSession({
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

export async function deleteWorkSessionAction(id: string) {
  try {
    const user = await requireAuth()
    await WorkSessionService.deleteSession(user.id, id)
    revalidatePath('/')
    return { success: true as const }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to delete work session'
    return { success: false as const, error: message }
  }
}
