import { db } from '../db'
import { eventBus } from '../events'
import { Prisma } from '@prisma/client'

export type TransactionalDbClient = Omit<typeof db, '$extends' | '$transaction' | '$disconnect' | '$connect' | '$on' | '$use'>

const VARIABLE_VALUE_NAME_PATTERN =
  /(fuel|petrol|diesel|spend|expense|bill|emi|rent|payment|cash|rupee|inr|amount|grocer|coffee|water)/i

export function requiresCompletionValue(template: {
  name?: string | null
  category?: string | null
  amount?: number | null
  metadata?: unknown
}): boolean {
  if (template.metadata) {
    try {
      const meta =
        typeof template.metadata === 'string'
          ? (JSON.parse(template.metadata) as Record<string, unknown>)
          : (template.metadata as Record<string, unknown>)
      const completion = meta?.completion as
        | { method?: string; value?: { required?: boolean } }
        | undefined
      if (completion?.method === 'VALUE') {
        return completion.value?.required !== false
      }
      if (completion?.method === 'CHECKBOX') {
        return false
      }
    } catch {
      // Ignore malformed metadata
    }
  }

  if (template.category?.toLowerCase() === 'finance') return true
  if (typeof template.amount === 'number' && template.amount > 0) return true
  return VARIABLE_VALUE_NAME_PATTERN.test(template.name || '')
}

export function hasCompletionValue(
  amount?: number | null,
  payload?: unknown
): boolean {
  if (typeof amount === 'number' && Number.isFinite(amount) && amount > 0) {
    return true
  }
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const obj = payload as Record<string, unknown>
    if (
      'value' in obj &&
      obj.value !== undefined &&
      obj.value !== null &&
      String(obj.value).trim() !== ''
    ) {
      return true
    }
  }
  return false
}

export class ActivityService {
  /**
   * Log an activity occurrence. This is the single writer to ActivityLog.
   */
  static async logActivity(
    params: {
    id?: string
    userId: string
    templateId: string
    date: string // YYYY-MM-DD
    status: string // done, skipped, paid, etc.
    note?: string | null
    amount?: number | null
    payload?: unknown
    weightRecordId?: string | null
    leaveRecordId?: string | null
    journalEntryId?: string | null
    workSessionId?: string | null
    },
    client: TransactionalDbClient = db,
  ) {
    const { id, userId, templateId, date, status, note, amount, payload, weightRecordId, leaveRecordId, journalEntryId, workSessionId } = params
    const logDate = new Date(`${date}T12:00:00.000Z`)

    // First check if a log with this exact ID already exists
    let existing = id ? await client.activityLog.findUnique({
      where: { id }
    }) : null

    // Check for existing log for this date and template if not found by ID
    if (!existing) {
      existing = await client.activityLog.findFirst({
        where: {
          userId,
          activityId: templateId,
          logDate,
          deletedAt: null
        }
      })
    }

    // If no existing log by date/template, but we have a journalEntryId, check if there's already a log for it
    if (!existing && journalEntryId) {
      console.log(`[ActivityService] Checking for existing log with journalEntryId: ${journalEntryId}`)
      existing = await client.activityLog.findFirst({
        where: {
          journalEntryId
          // Note: We don't filter by deletedAt here because journalEntryId is unique
          // If a log exists with this journalEntryId, we must update it even if deleted
        }
      })
      if (existing) {
        console.log(`[ActivityService] Found existing log ${existing.id} for journalEntryId ${journalEntryId}, deletedAt: ${existing.deletedAt}`)
      } else {
        console.log(`[ActivityService] No existing log found for journalEntryId ${journalEntryId}`)
      }
    }

    let log
    if (existing) {
      if (existing.userId !== userId) {
        throw new Error('Log record not found or unauthorized')
      }
      log = await client.activityLog.update({
        where: { id: existing.id },
        data: {
          status,
          deletedAt: null,
          note: note !== undefined ? note : existing.note,
          amount: amount !== undefined ? amount : existing.amount,
          payload: payload !== undefined ? (payload as Prisma.InputJsonValue) : (existing.payload as Prisma.InputJsonValue),
          weightRecordId: weightRecordId !== undefined ? weightRecordId : existing.weightRecordId,
          leaveRecordId: leaveRecordId !== undefined ? leaveRecordId : existing.leaveRecordId,
          journalEntryId: journalEntryId !== undefined ? journalEntryId : existing.journalEntryId,
          workSessionId: workSessionId !== undefined ? workSessionId : existing.workSessionId,
          version: { increment: 1 }
        }
      })
    } else {
      log = await client.activityLog.create({
        data: {
          id: id ?? undefined,
          userId,
          activityId: templateId,
          logDate,
          status,
          note: note ?? null,
          amount: amount ?? null,
          payload: payload !== undefined ? (payload as Prisma.InputJsonValue) : Prisma.DbNull,
          weightRecordId: weightRecordId ?? null,
          leaveRecordId: leaveRecordId ?? null,
          journalEntryId: journalEntryId ?? null,
          workSessionId: workSessionId ?? null
        }
      })
    }

    // Publish event
    if (status === 'done' || status === 'paid' || status === 'completed') {
      await eventBus.publish('ACTIVITY_COMPLETED', {
        logId: log.id,
        templateId,
        userId
      })
    } else if (status === 'skipped') {
      await eventBus.publish('ACTIVITY_SKIPPED', {
        templateId,
        userId
      })
    }

    return log
  }

  /**
   * Update an activity log entry.
   */
  static async updateLog(userId: string, id: string, data: {
    status?: string
    note?: string | null
    amount?: number | null
    payload?: unknown
  }) {
    const existing = await db.activityLog.findUnique({ where: { id } })
    if (!existing || existing.userId !== userId || existing.deletedAt !== null) {
      throw new Error('Log record not found or unauthorized')
    }

    const { count } = await db.activityLog.updateMany({
      where: { id, userId, deletedAt: null },
      data: {
        status: data.status,
        note: data.note !== undefined ? data.note : undefined,
        amount: data.amount !== undefined ? data.amount : undefined,
        payload: data.payload !== undefined ? (data.payload as Prisma.InputJsonValue) : undefined,
        version: { increment: 1 },
      }
    })
    if (count === 0) {
      throw new Error('Log record not found or unauthorized')
    }

    const log = await db.activityLog.findUnique({ where: { id } })
    if (!log) {
      throw new Error('Log record not found or unauthorized')
    }

    // Publish event
    if (data.status && data.status !== existing.status) {
      if (data.status === 'done' || data.status === 'paid' || data.status === 'completed') {
        await eventBus.publish('ACTIVITY_COMPLETED', {
          logId: log.id,
          templateId: log.activityId,
          userId
        })
      } else if (data.status === 'skipped') {
        await eventBus.publish('ACTIVITY_SKIPPED', {
          templateId: log.activityId,
          userId
        })
      }
    }

    return log
  }

  /**
   * soft delete an activity log entry
   */
  static async deleteLog(userId: string, logId: string, client: TransactionalDbClient = db) {
    const existing = await client.activityLog.findUnique({ where: { id: logId } })
    if (!existing || existing.userId !== userId) {
      throw new Error('Log record not found or unauthorized')
    }

    // If already soft-deleted, return existing record idempotently
    if (existing.deletedAt) {
      return existing
    }

    // Cascade soft deletions to linked sub-records scoped strictly to userId
    // NOTE: We do NOT delete the journal entry because it should persist independently
    if (existing.weightRecordId) {
      await client.weightRecord.updateMany({
        where: { id: existing.weightRecordId, userId, deletedAt: null },
        data: { deletedAt: new Date() }
      })
    }
    if (existing.leaveRecordId) {
      await client.leaveRecord.updateMany({
        where: { id: existing.leaveRecordId, userId, deletedAt: null },
        data: { deletedAt: new Date() }
      })
    }
    if (existing.workSessionId) {
      await client.workSession.updateMany({
        where: { id: existing.workSessionId, userId, deletedAt: null },
        data: { deletedAt: new Date() }
      })
    }
    // Journal entries are NOT deleted when activity log is deleted
    // They should persist independently

    return await client.activityLog.update({
      where: { id: logId },
      data: { deletedAt: new Date(), version: { increment: 1 } }
    })
  }

  /**
   * Find or create the default template for a system activity type.
   */
  static async getOrCreateDefaultTemplate(
    userId: string,
    type: 'JOURNAL' | 'LEAVE' | 'PERSONAL',
    name: string,
    category: string,
    icon: string,
    color: string,
    client: TransactionalDbClient = db
  ) {
    const existing = await client.activityTemplate.findFirst({
      where: {
        userId,
        type,
        name,
        isActive: true,
        deletedAt: null
      }
    })

    if (existing) return existing

    return await client.activityTemplate.create({
      data: {
        userId,
        name,
        category,
        type,
        icon,
        color,
        recurrenceType: 'daily',
        isActive: true
      }
    })
  }
}
