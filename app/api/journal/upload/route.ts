import { NextRequest, NextResponse } from 'next/server'
import { SessionService } from '@/lib/services/SessionService'
import { AuthorizationService } from '@/lib/services/AuthorizationService'
import { EntitlementService } from '@/lib/services/EntitlementService'
import { StorageService } from '@/lib/services/StorageService'
import { db } from '@/lib/db'
import {
  encryptTitle,
  encryptMimeType,
  encryptBuffer,
} from '@/lib/vault-crypto'
import { randomUUID } from 'crypto'
import path from 'path'

const MAX_JOURNAL_IMAGE_SIZE = 5 * 1024 * 1024 // 5 MB
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
])

function getExtension(mimeType: string, originalName: string): string {
  switch (mimeType) {
    case 'image/jpeg': return 'jpg'
    case 'image/png': return 'png'
    case 'image/webp': return 'webp'
    case 'image/gif': return 'gif'
    default: {
      const ext = path.extname(originalName).replace('.', '').toLowerCase()
      return ext || 'png'
    }
  }
}

function normalizeSearchName(filename: string): string {
  return filename.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim()
}

export async function POST(request: NextRequest) {
  let storageKey: string | null = null
  let userId: string | null = null

  try {
    const user = await SessionService.resolveAuthFromRequest(request)
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }
    userId = user.id

    try {
      await AuthorizationService.assertUserModuleAccess(user, 'journal')
    } catch {
      return NextResponse.json({ error: 'Access denied to Journal module' }, { status: 403 })
    }

    const hasAccess = await EntitlementService.hasFeature(user.id, 'advanced_journal')
    if (!hasAccess) {
      return NextResponse.json(
        {
          error: 'Journal image uploads require an active Tracker Pro subscription.',
          code: 'PRO_REQUIRED'
        },
        { status: 403 }
      )
    }

    const { rateLimiter } = await import('@/lib/services/RateLimiter')
    const limit = await rateLimiter.check(`upload:journal:${user.id}`, 20, 60)
    if (!limit.allowed) {
      return NextResponse.json(
        { error: `Upload rate limit exceeded. Retry in ${limit.retryAfterSeconds} seconds.` },
        { status: 429 }
      )
    }

    const formData = await request.formData()
    const file = formData.get('file')
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'No file provided' }, { status: 400 })
    }

    if (file.size <= 0) {
      return NextResponse.json({ error: 'File is empty' }, { status: 400 })
    }
    if (file.size > MAX_JOURNAL_IMAGE_SIZE) {
      return NextResponse.json(
        { error: `File too large. Maximum size is ${MAX_JOURNAL_IMAGE_SIZE / (1024 * 1024)} MB` },
        { status: 413 }
      )
    }

    const mimeType = file.type || 'application/octet-stream'
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      return NextResponse.json({ error: 'Unsupported file format' }, { status: 400 })
    }

    const fileId = randomUUID()
    storageKey = fileId
    const extension = getExtension(mimeType, file.name)
    const rawBuffer = Buffer.from(await file.arrayBuffer())
    const { encryptedBuffer, iv, tag } = encryptBuffer(rawBuffer)

    await StorageService.saveVaultFile(user.id, storageKey, encryptedBuffer)

    try {
      const attachment = await db.$transaction(async (tx) => {
        // Serialize creation of the shared smart-folder so concurrent uploads do not
        // create duplicate folders for the same user.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('vault-upload:' || ${user.id}))`

        const currentFileCount = await tx.secureDocument.count({
          where: { userId: user.id, isFolder: false, deletedAt: null },
        })
        const capacity = await EntitlementService.checkVaultCapacity(user.id, currentFileCount)
        if (!capacity.allowed) {
          throw Object.assign(
            new Error(`Vault storage limit reached (${capacity.maxFiles} files on Free plan).`),
            { code: 'VAULT_LIMIT_EXCEEDED' },
          )
        }

        let folder = await tx.secureDocument.findFirst({
          where: {
            userId: user.id,
            isFolder: true,
            parentId: null,
            deletedAt: null,
            searchName: 'journal attachments',
          },
          select: { id: true },
        })

        if (!folder) {
          folder = await tx.secureDocument.create({
            data: {
              userId: user.id,
              encryptedTitle: encryptTitle('Journal Attachments'),
              searchName: 'journal attachments',
              mimeGroup: 'folder',
              isFolder: true,
            },
            select: { id: true },
          })
        }

        const document = await tx.secureDocument.create({
          data: {
            userId: user.id,
            encryptedTitle: encryptTitle(file.name),
            searchName: normalizeSearchName(file.name),
            encryptedType: encryptMimeType(mimeType),
            mimeGroup: 'IMAGE',
            extension,
            storageKey,
            storageProvider: 'storage_service',
            iv,
            tag,
            fileSize: file.size,
            isFolder: false,
            parentId: folder.id,
            metadata: { category: 'Journal Attachments', sourceModule: 'journal' },
          },
          select: { id: true },
        })

        return tx.attachment.create({
          data: {
            userId: user.id,
            fileName: file.name,
            fileKey: fileId,
            fileSize: file.size,
            mimeType,
            documentId: document.id,
          },
        })
      })

      return NextResponse.json({
        success: true,
        url: `/api/journal/image/${attachment.fileKey}`,
        name: file.name,
        size: file.size,
      })
    }
  } catch (err) {
    if (storageKey && userId) {
      try {
        await StorageService.deleteVaultFile(userId, storageKey)
      } catch (cleanupErr) {
        console.error('[JournalUpload] Failed to clean up an uncommitted encrypted file:', cleanupErr)
      }
    }
    const errorCode = err && typeof err === 'object' && 'code' in err
      ? String((err as { code: unknown }).code)
      : undefined
    if (errorCode === 'VAULT_LIMIT_EXCEEDED') {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Vault storage limit reached', code: errorCode },
        { status: 403 },
      )
    }
    console.error('[JournalUpload] Error uploading file:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
