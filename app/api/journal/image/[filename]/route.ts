import { NextRequest, NextResponse } from 'next/server'
import { SessionService } from '@/lib/services/SessionService'
import { AuthorizationService } from '@/lib/services/AuthorizationService'
import { StorageService } from '@/lib/services/StorageService'
import { decryptBuffer } from '@/lib/vault-crypto'
import { db } from '@/lib/db'
import path from 'path'

const MIME_MAP: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ filename: string }> }
) {
  try {
    const user = await SessionService.resolveAuthFromRequest(request)
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }

    try {
      await AuthorizationService.assertUserModuleAccess(user, 'journal')
    } catch {
      return NextResponse.json({ error: 'Access denied to Journal module' }, { status: 403 })
    }

    const { filename } = await params
    // Prevent directory traversal
    const safeFilename = path.basename(filename)
    if (!safeFilename || safeFilename !== filename) {
      return NextResponse.json({ error: 'Invalid filename' }, { status: 400 })
    }

    // ─── Database-backed Ownership Verification ───────────────────────
    const attachment = await db.attachment.findFirst({
      where: {
        userId: user.id,
        fileKey: safeFilename,
      }
    })

    if (!attachment) {
      return NextResponse.json({ error: 'Image not found' }, { status: 404 })
    }

    let fileBuffer: Buffer
    if (attachment.documentId) {
      // New uploads use the same encrypted canonical file as the Vault. The
      // legacy journal storage path below remains for previously uploaded images.
      const document = await db.secureDocument.findFirst({
        where: {
          id: attachment.documentId,
          userId: user.id,
          isFolder: false,
          deletedAt: null,
        },
        select: { storageKey: true, iv: true, tag: true },
      })
      if (!document?.storageKey || !document.iv || !document.tag) {
        return NextResponse.json({ error: 'Image not found' }, { status: 404 })
      }

      try {
        const encrypted = await StorageService.readVaultFile(user.id, document.storageKey)
        fileBuffer = decryptBuffer(encrypted, document.iv, document.tag)
      } catch (error) {
        console.error('[JournalImage] Failed to read or decrypt central file:', error)
        return NextResponse.json({ error: 'Image not found in storage' }, { status: 404 })
      }
    } else {
      try {
        fileBuffer = await StorageService.readJournalImage(user.id, safeFilename)
      } catch {
        return NextResponse.json({ error: 'Image not found in storage' }, { status: 404 })
      }
    }

    const ext = path.extname(safeFilename).toLowerCase()
    const contentType = attachment.mimeType || MIME_MAP[ext] || 'application/octet-stream'

    return new NextResponse(new Uint8Array(fileBuffer), {
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (err) {
    console.error('[JournalImage] Error reading file:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
