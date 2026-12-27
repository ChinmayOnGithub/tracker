import { apiSuccess, apiError } from '@/lib/api-response'
import { AuthService } from '@/lib/services/AuthService'
import { db } from '@/lib/db'
import { decryptTitle } from '@/lib/vault-crypto'

/**
 * Sentinel timestamp used to mark items permanently removed from Recycle Bin
 * while preserving the repository-wide soft-delete-only DB safety invariant
 * enforced by `lib/db.ts`.
 */
const PURGED_DELETED_AT = new Date(0)

const SUPPORTED_ENTITY_TYPES = new Set([
  'journal',
  'note',
  'activity_template',
  'weight',
  'leave',
  'vault',
] as const)

type SupportedEntityType =
  | 'journal'
  | 'note'
  | 'activity_template'
  | 'weight'
  | 'leave'
  | 'vault'

interface BinTargetItem {
  entityType: string
  id: string
}

async function applyBinMutationForEntity(
  userId: string,
  entityType: SupportedEntityType,
  ids: string[],
  action: 'restore' | 'delete'
): Promise<number> {
  if (ids.length === 0) return 0
  const nextDeletedAt = action === 'restore' ? null : PURGED_DELETED_AT
  const binScopeWhere = {
    id: { in: ids },
    userId,
    deletedAt: { gt: PURGED_DELETED_AT },
  }

  switch (entityType) {
    case 'journal': {
      const res = await db.journalEntry.updateMany({
        where: binScopeWhere,
        data: { deletedAt: nextDeletedAt },
      })
      if (res.count > 0) {
        await db.activityLog.updateMany({
          where: {
            journalEntryId: { in: ids },
            userId,
            deletedAt: { gt: PURGED_DELETED_AT },
          },
          data: { deletedAt: nextDeletedAt },
        })
      }
      return res.count
    }
    case 'note': {
      const res = await db.note.updateMany({
        where: binScopeWhere,
        data:
          action === 'restore'
            ? { deletedAt: null, version: { increment: 1 } }
            : { deletedAt: PURGED_DELETED_AT },
      })
      return res.count
    }
    case 'activity_template': {
      const res = await db.activityTemplate.updateMany({
        where: binScopeWhere,
        data:
          action === 'restore'
            ? { deletedAt: null, version: { increment: 1 } }
            : { deletedAt: PURGED_DELETED_AT },
      })
      return res.count
    }
    case 'weight': {
      const res = await db.weightRecord.updateMany({
        where: binScopeWhere,
        data: { deletedAt: nextDeletedAt },
      })
      if (res.count > 0) {
        await db.activityLog.updateMany({
          where: {
            weightRecordId: { in: ids },
            userId,
            deletedAt: { gt: PURGED_DELETED_AT },
          },
          data: { deletedAt: nextDeletedAt },
        })
      }
      return res.count
    }
    case 'leave': {
      const res = await db.leaveRecord.updateMany({
        where: binScopeWhere,
        data: { deletedAt: nextDeletedAt },
      })
      if (res.count > 0) {
        await db.activityLog.updateMany({
          where: {
            userId,
            deletedAt: { gt: PURGED_DELETED_AT },
            OR: [
              { leaveRecordId: { in: ids } },
              ...ids.map((id) => ({ payload: { path: ['leaveRecordId'], equals: id } })),
            ],
          },
          data: { deletedAt: nextDeletedAt },
        })
      }
      return res.count
    }
    case 'vault': {
      const res = await db.secureDocument.updateMany({
        where: binScopeWhere,
        data: { deletedAt: nextDeletedAt },
      })
      return res.count
    }
  }
}

export async function GET(request: Request) {
  try {
    const user = await AuthService.resolveAuthFromRequest(request)
    if (!user) {
      return apiError('UNAUTHENTICATED', 'Missing or invalid session token', 401)
    }

    const binWhere = { userId: user.id, deletedAt: { gt: PURGED_DELETED_AT } }

    const [
      deletedJournals,
      deletedNotes,
      deletedTemplates,
      deletedWeights,
      deletedLeaves,
      deletedDocuments,
    ] = await Promise.all([
      db.journalEntry.findMany({
        where: binWhere,
        orderBy: { deletedAt: 'desc' },
        take: 50,
      }),
      db.note.findMany({
        where: binWhere,
        orderBy: { deletedAt: 'desc' },
        take: 50,
      }),
      db.activityTemplate.findMany({
        where: binWhere,
        orderBy: { deletedAt: 'desc' },
        take: 50,
      }),
      db.weightRecord.findMany({
        where: binWhere,
        orderBy: { deletedAt: 'desc' },
        take: 50,
      }),
      db.leaveRecord.findMany({
        where: binWhere,
        orderBy: { deletedAt: 'desc' },
        take: 50,
      }),
      db.secureDocument.findMany({
        where: binWhere,
        orderBy: { deletedAt: 'desc' },
        take: 50,
      }),
    ])

    const items = [
      ...deletedJournals.map((j) => ({
        id: j.id,
        entityType: 'journal' as const,
        title: `Journal: ${j.journalDate.toISOString().slice(0, 10)}`,
        preview: j.content ? j.content.slice(0, 120).replace(/<[^>]*>/g, '') : null,
        deletedAt: j.deletedAt?.toISOString() || new Date().toISOString(),
      })),
      ...deletedNotes.map((n) => ({
        id: n.id,
        entityType: 'note' as const,
        title: n.title || 'Untitled Note',
        preview: n.content ? n.content.slice(0, 120) : null,
        deletedAt: n.deletedAt?.toISOString() || new Date().toISOString(),
      })),
      ...deletedTemplates.map((t) => ({
        id: t.id,
        entityType: 'activity_template' as const,
        title: `Activity: ${t.name}`,
        preview: `${t.category} • ${t.recurrenceType}`,
        deletedAt: t.deletedAt?.toISOString() || new Date().toISOString(),
      })),
      ...deletedWeights.map((w) => ({
        id: w.id,
        entityType: 'weight' as const,
        title: `Weight Record: ${w.weight} kg`,
        preview: w.notes || `Logged on ${w.date.toISOString().slice(0, 10)}`,
        deletedAt: w.deletedAt?.toISOString() || new Date().toISOString(),
      })),
      ...deletedLeaves.map((l) => ({
        id: l.id,
        entityType: 'leave' as const,
        title: `Time Off: ${l.leaveType} (${l.totalDays}d)`,
        preview: `${l.startDate.toISOString().slice(0, 10)} to ${l.endDate.toISOString().slice(0, 10)}${l.notes ? ' • ' + l.notes : ''}`,
        deletedAt: l.deletedAt?.toISOString() || new Date().toISOString(),
      })),
      ...deletedDocuments.map((doc) => {
        let name = doc.searchName || 'Document'
        try {
          name = decryptTitle(doc.encryptedTitle)
        } catch {
          name = doc.searchName || 'Document'
        }
        return {
          id: doc.id,
          entityType: 'vault' as const,
          title: `${doc.isFolder ? 'Folder' : 'File'}: ${name}`,
          preview: doc.isFolder
            ? 'Vault Folder'
            : `${doc.extension?.toUpperCase() || 'FILE'} • ${doc.fileSize ? Math.round(doc.fileSize / 1024) + ' KB' : 'Encrypted'}`,
          deletedAt: doc.deletedAt?.toISOString() || new Date().toISOString(),
        }
      }),
    ].sort((a, b) => new Date(b.deletedAt).getTime() - new Date(a.deletedAt).getTime())

    return apiSuccess({ items })
  } catch (error) {
    console.error('[MobileBinGet] Internal error:', error)
    return apiError('INTERNAL_ERROR', 'Failed to retrieve bin items', 500)
  }
}

export async function POST(request: Request) {
  try {
    const user = await AuthService.resolveAuthFromRequest(request)
    if (!user) {
      return apiError('UNAUTHENTICATED', 'Missing or invalid session token', 401)
    }

    let body: {
      entityType?: string
      id?: string
      action?: string
      items?: BinTargetItem[]
    }
    try {
      body = await request.json()
    } catch {
      return apiError('VALIDATION_ERROR', 'Invalid JSON payload', 400)
    }

    const { entityType, id, action, items } = body

    if (action !== 'restore' && action !== 'delete') {
      return apiError(
        'VALIDATION_ERROR',
        'Invalid action. Supported actions are "restore" and "delete"',
        400
      )
    }

    const targets: BinTargetItem[] = Array.isArray(items) && items.length > 0
      ? items
      : id && entityType
        ? [{ entityType, id }]
        : []

    if (targets.length === 0) {
      return apiError(
        'VALIDATION_ERROR',
        'Provide either (entityType + id) or a non-empty items array',
        400
      )
    }

    const groupedIds = new Map<SupportedEntityType, string[]>()
    for (const target of targets) {
      if (!target.id || !target.entityType) {
        return apiError('VALIDATION_ERROR', 'Each target must include entityType and id', 400)
      }
      if (!SUPPORTED_ENTITY_TYPES.has(target.entityType as SupportedEntityType)) {
        return apiError('VALIDATION_ERROR', `Unsupported entity type: ${target.entityType}`, 400)
      }
      const key = target.entityType as SupportedEntityType
      const existing = groupedIds.get(key) ?? []
      if (!existing.includes(target.id)) {
        existing.push(target.id)
      }
      groupedIds.set(key, existing)
    }

    let affectedCount = 0
    for (const [type, ids] of groupedIds.entries()) {
      affectedCount += await applyBinMutationForEntity(user.id, type, ids, action)
    }

    if (affectedCount === 0) {
      return apiError('NOT_FOUND', 'No matching items found in Bin', 404)
    }

    return apiSuccess({
      restored: action === 'restore',
      deleted: action === 'delete',
      count: affectedCount,
    })
  } catch (error) {
    console.error('[MobileBinPost] Internal error:', error)
    return apiError('INTERNAL_ERROR', 'Failed to process bin action', 500)
  }
}
