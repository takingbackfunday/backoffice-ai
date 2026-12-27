import { createHash, randomBytes } from 'crypto'
import { clerkClient } from '@clerk/nextjs/server'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { seal, open } from '@/lib/bank-import/secret-box'
import { compressReceiptImage } from '@/lib/ocr/compress-image'
import {
  extractReceiptData, extractReceiptDataFromImage, extractReceiptDataFromPdf,
  type ExtractedReceiptData,
} from '@/lib/ocr/extract-receipt'
import { UTApi } from 'uploadthing/server'
import { runUniqueReceiptAutoLinks, toAutoLinkCandidateReceipt } from '@/lib/receipt-matching'
import {
  ACCEPTED_MIME_TYPES, DAILY_EMAIL_LIMIT, INBOUND_ALIAS_PURPOSE, INBOUND_DOMAIN,
  MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, PREVIOUS_TOKEN_GRACE_DAYS,
} from './config'
import {
  classifySender, hashToken, htmlToText, isGmailForwardingConfirmation,
  matchAliasToken, recipientTokenCandidates, type NormalizedInboundWebhook,
} from './routing'
import {
  downloadReceivedAttachment, fetchReceivedEmail,
  type FetchedAttachmentMeta, type FetchedReceivedEmail,
} from './resend'

/**
 * Email-in receipts service (SDD §3.12). Nothing from an email touches the
 * ledger: the webhook records an InboundEmail, the job turns attachments /
 * bodies into NEEDS_REVIEW receipts (and draft bills only against existing
 * vendors). HIGH-confidence auto-linking happens only for OWNER_VERIFIED
 * senders. All external effects (Resend fetch, extraction, storage) are
 * injectable so disposable-Postgres fixtures can prove the paths offline.
 */

const utapi = new UTApi()

export interface InboundProcessDeps {
  fetchEmail: (providerEmailId: string) => Promise<FetchedReceivedEmail>
  fetchAttachment: (emailId: string, attachment: FetchedAttachmentMeta) => Promise<Buffer>
  extractImage: (dataUri: string) => Promise<ExtractedReceiptData>
  extractPdf: (dataUri: string) => Promise<ExtractedReceiptData>
  extractText: (text: string) => Promise<ExtractedReceiptData>
  storeOriginal: (input: { buffer: Buffer; filename: string; mimeType: string }) => Promise<{ key: string }>
  makeThumbnail: (buffer: Buffer, mimeType: string) => Promise<string | null>
}

async function defaultStoreOriginal(input: { buffer: Buffer; filename: string; mimeType: string }): Promise<{ key: string }> {
  const file = new File([new Uint8Array(input.buffer)], input.filename, { type: input.mimeType })
  const result = await utapi.uploadFiles(file)
  if (result.error || !result.data) throw new Error('Private original storage upload failed')
  // Only the storage key is persisted; the URL is never exposed for originals.
  return { key: result.data.key }
}

async function defaultMakeThumbnail(buffer: Buffer, mimeType: string): Promise<string | null> {
  if (!mimeType.startsWith('image/')) return null
  try {
    const compressed = await compressReceiptImage(buffer)
    const file = new File([new Uint8Array(compressed.buffer)], 'receipt-thumb.webp', { type: compressed.mimeType })
    const result = await utapi.uploadFiles(file)
    return result.error || !result.data ? null : result.data.ufsUrl
  } catch {
    return null
  }
}

export const defaultInboundDeps: InboundProcessDeps = {
  fetchEmail: fetchReceivedEmail,
  fetchAttachment: downloadReceivedAttachment,
  extractImage: extractReceiptDataFromImage,
  extractPdf: extractReceiptDataFromPdf,
  extractText: extractReceiptData,
  storeOriginal: defaultStoreOriginal,
  makeThumbnail: defaultMakeThumbnail,
}

/** The owner's verified Clerk email addresses, lowercased (sender trust). */
export async function verifiedSenderEmails(userId: string): Promise<Set<string>> {
  const client = await clerkClient()
  const user = await client.users.getUser(userId)
  const emails = new Set<string>()
  for (const entry of user.emailAddresses ?? []) {
    const address = entry.emailAddress?.trim().toLowerCase()
    if (address) emails.add(address)
  }
  const primary = user.primaryEmailAddress?.emailAddress?.trim().toLowerCase()
  if (primary) emails.add(primary)
  return emails
}

function newToken(): string {
  return randomBytes(32).toString('base64url')
}

async function createAlias(userId: string) {
  const token = newToken()
  return prisma.inboundReceiptAlias.create({
    data: {
      userId,
      tokenHash: hashToken(token),
      tokenCipher: seal(token, INBOUND_ALIAS_PURPOSE),
    },
  })
}

/** Returns the owner's forwarding address, creating the alias on first use. */
export async function getInboundAlias(userId: string) {
  const existing = await prisma.inboundReceiptAlias.findUnique({ where: { userId } })
  const alias = existing ?? await createAlias(userId)
  const token = open(alias.tokenCipher, INBOUND_ALIAS_PURPOSE)
  return {
    address: `receipts+${token}@${INBOUND_DOMAIN}`,
    enabled: alias.enabled,
    lastUsedAt: alias.lastUsedAt,
    createdAt: alias.createdAt,
  }
}

/** Attended rotation: the previous token stays valid for a 14-day grace period. */
export async function rotateInboundAlias(userId: string) {
  const existing = await prisma.inboundReceiptAlias.findUnique({ where: { userId } })
  if (!existing) return getInboundAlias(userId)
  const token = newToken()
  const validUntil = new Date(Date.now() + PREVIOUS_TOKEN_GRACE_DAYS * 24 * 60 * 60 * 1000)
  await prisma.inboundReceiptAlias.update({
    where: { userId },
    data: {
      previousTokenHash: existing.tokenHash,
      previousValidUntil: validUntil,
      tokenHash: hashToken(token),
      tokenCipher: seal(token, INBOUND_ALIAS_PURPOSE),
      enabled: true,
    },
  })
  return getInboundAlias(userId)
}

export interface RecordInboundResult {
  inboundEmail: { id: string; userId: string; status: string } | null
  duplicate: boolean
  routed: boolean
}

export async function recordInboundEmail(
  input: NormalizedInboundWebhook,
  deps: { verifiedSenderEmails?: (userId: string) => Promise<Set<string>> } = {},
): Promise<RecordInboundResult> {
  const candidates = recipientTokenCandidates({
    receivedFor: input.receivedFor,
    to: input.to,
    cc: input.cc,
  })
  const hashes = candidates.map(hashToken)
  if (!hashes.length) return { inboundEmail: null, duplicate: false, routed: false }

  const aliases = await prisma.inboundReceiptAlias.findMany({
    where: {
      OR: [
        { tokenHash: { in: hashes } },
        { previousTokenHash: { in: hashes } },
      ],
    },
  })
  const now = new Date()
  const alias = aliases.find(a => matchAliasToken(candidates, a, now) !== null)
  if (!alias) return { inboundEmail: null, duplicate: false, routed: false }

  await prisma.inboundReceiptAlias.update({
    where: { id: alias.id },
    data: { lastUsedAt: now },
  })

  const verified = await (deps.verifiedSenderEmails ?? verifiedSenderEmails)(alias.userId)
  const senderTrust = classifySender(input.fromAddress, verified)

  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000)
  const todayCount = await prisma.inboundEmail.count({
    where: { userId: alias.userId, receivedAt: { gte: since } },
  })
  const overLimit = todayCount >= DAILY_EMAIL_LIMIT

  try {
    const inboundEmail = await prisma.inboundEmail.create({
      data: {
        userId: alias.userId,
        providerEmailId: input.providerEmailId,
        receivedAt: now,
        fromAddress: input.fromAddress,
        subject: input.subject,
        senderTrust,
        status: overLimit ? 'IGNORED' : 'RECEIVED',
        ignoredReason: overLimit ? 'daily-limit-exceeded' : null,
        attachmentCount: input.attachmentMeta.length,
      },
    })
    return {
      inboundEmail: { id: inboundEmail.id, userId: inboundEmail.userId, status: inboundEmail.status },
      duplicate: false,
      routed: true,
    }
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const existing = await prisma.inboundEmail.findUnique({
        where: { providerEmailId: input.providerEmailId },
        select: { id: true, userId: true, status: true },
      })
      return {
        inboundEmail: existing ? { id: existing.id, userId: existing.userId, status: existing.status } : null,
        duplicate: true,
        routed: true,
      }
    }
    throw err
  }
}

export async function listInboundEmails(userId: string, limit = 50) {
  return prisma.inboundEmail.findMany({
    where: { userId },
    orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
    take: Math.min(Math.max(limit, 1), 100),
    select: {
      id: true, receivedAt: true, fromAddress: true, subject: true, senderTrust: true,
      status: true, ignoredReason: true, attachmentCount: true, receiptCount: true, lastError: true,
    },
  })
}

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

function attachmentMime(att: FetchedAttachmentMeta): string | null {
  if (att.contentType && (ACCEPTED_MIME_TYPES as readonly string[]).includes(att.contentType)) return att.contentType
  const ext = att.filename?.split('.').pop()?.toLowerCase()
  return ext && MIME_BY_EXTENSION[ext] ? MIME_BY_EXTENSION[ext] : null
}

function dataUri(buffer: Buffer, mimeType: string): string {
  return `data:${mimeType};base64,${buffer.toString('base64')}`
}

function isInvoiceShaped(data: ExtractedReceiptData): boolean {
  return Boolean(
    data.vendor?.trim()
    && data.date && /^\d{4}-\d{2}-\d{2}$/.test(data.date)
    && typeof data.total === 'number' && data.total > 0,
  )
}

/** Draft EMAIL bill only when the extracted vendor already exists (SDD §3.12 step 6). */
async function maybeCreateEmailBill(userId: string, data: ExtractedReceiptData): Promise<string | null> {
  if (!isInvoiceShaped(data)) return null
  const vendor = await prisma.vendor.findFirst({
    where: { userId, name: { equals: data.vendor!.trim(), mode: 'insensitive' } },
    select: { id: true },
  })
  if (!vendor) return null
  const bill = await prisma.bill.create({
    data: {
      userId,
      vendorId: vendor.id,
      source: 'EMAIL',
      status: 'RECEIVED',
      amount: data.total!.toFixed(2),
      issueDate: new Date(`${data.date}T00:00:00Z`),
    },
    select: { id: true },
  })
  return bill.id
}

/**
 * Batch HIGH-confidence auto-link for the receipts just created from one
 * email, via the shared bidirectional-uniqueness selector. Callers persist
 * every attachment/receipt first so identical attachments in one email
 * cannot arbitrarily claim the same transaction. Verified senders only.
 */
async function maybeAutoLink(
  userId: string,
  senderTrust: string,
  created: readonly { id: string; data: ExtractedReceiptData }[],
): Promise<void> {
  if (senderTrust !== 'OWNER_VERIFIED' || created.length === 0) return
  const days = created
    .map(receipt => toAutoLinkCandidateReceipt({
      id: receipt.id,
      status: 'NEEDS_REVIEW',
      extractedData: receipt.data,
    }).date)
    .filter((date): date is string => date !== null)
    .sort()
  if (days.length === 0) return
  await runUniqueReceiptAutoLinks(userId, {
    targetReceiptIds: created.map(receipt => receipt.id),
    rangeStart: days[0],
    rangeEnd: days[days.length - 1],
  })
}

export interface ProcessInboundResult {
  status: string
  receiptCount: number
}

export async function processInboundEmail(
  inboundEmailId: string,
  deps: InboundProcessDeps = defaultInboundDeps,
): Promise<ProcessInboundResult> {
  const row = await prisma.inboundEmail.findUnique({ where: { id: inboundEmailId } })
  if (!row) throw new Error('Inbound email not found')
  if (row.status === 'DONE' || row.status === 'IGNORED') {
    return { status: row.status, receiptCount: row.receiptCount }
  }

  try {
    if (isGmailForwardingConfirmation(row.fromAddress)) {
      // Shown in the inbox with its reason; never auto-confirmed (SDD §3.12 step 8).
      await prisma.inboundEmail.update({
        where: { id: row.id },
        data: { status: 'IGNORED', ignoredReason: 'gmail-forwarding-confirmation' },
      })
      return { status: 'IGNORED', receiptCount: 0 }
    }

    await prisma.inboundEmail.update({ where: { id: row.id }, data: { status: 'PROCESSING', lastError: null } })

    const email = await deps.fetchEmail(row.providerEmailId)
    let receiptCount = 0
    let acceptedAttachments = 0
    let sawUsableAttachment = false
    const createdReceipts: { id: string; data: ExtractedReceiptData }[] = []

    for (const att of email.attachments.slice(0, MAX_ATTACHMENTS)) {
      const mimeType = attachmentMime(att)
      if (!mimeType) continue
      const buffer = await deps.fetchAttachment(row.providerEmailId, att)
      if (buffer.length > MAX_ATTACHMENT_BYTES) continue
      sawUsableAttachment = true
      acceptedAttachments += 1

      const originalHash = createHash('sha256').update(buffer).digest('hex')
      const duplicate = await prisma.receipt.findFirst({
        where: { userId: row.userId, originalHash },
        select: { id: true },
      })
      if (duplicate) continue

      const filename = att.filename?.trim() || `attachment-${att.id}`
      const stored = await deps.storeOriginal({ buffer, filename, mimeType })
      const extracted = mimeType === 'application/pdf'
        ? await deps.extractPdf(dataUri(buffer, mimeType))
        : await deps.extractImage(dataUri(buffer, mimeType))
      const thumbnailUrl = mimeType.startsWith('image/')
        ? await deps.makeThumbnail(buffer, mimeType)
        : null

      const receipt = await prisma.receipt.create({
        data: {
          userId: row.userId,
          status: 'NEEDS_REVIEW',
          source: 'EMAIL',
          inboundEmailId: row.id,
          originalFileKey: stored.key,
          thumbnailUrl,
          extractedData: extracted as unknown as Prisma.InputJsonValue,
          originalHash,
          originalSizeKb: Math.round(buffer.length / 1024),
          mimeType,
        },
        select: { id: true },
      })
      receiptCount += 1
      createdReceipts.push({ id: receipt.id, data: extracted })
      await maybeCreateEmailBill(row.userId, extracted)
    }

    if (!sawUsableAttachment) {
      const bodyText = email.text?.trim() || (email.html ? htmlToText(email.html) : '')
      if (bodyText) {
        const bytes = Buffer.from(bodyText, 'utf8')
        const originalHash = createHash('sha256').update(bytes).digest('hex')
        const duplicate = await prisma.receipt.findFirst({
          where: { userId: row.userId, originalHash },
          select: { id: true },
        })
        if (!duplicate) {
          const extracted = await deps.extractText(bodyText)
          const receipt = await prisma.receipt.create({
            data: {
              userId: row.userId,
              status: 'NEEDS_REVIEW',
              source: 'EMAIL',
              inboundEmailId: row.id,
              extractedData: extracted as unknown as Prisma.InputJsonValue,
              originalHash,
              originalSizeKb: Math.round(bytes.length / 1024),
              mimeType: 'text/plain',
            },
            select: { id: true },
          })
          receiptCount += 1
          createdReceipts.push({ id: receipt.id, data: extracted })
          await maybeCreateEmailBill(row.userId, extracted)
        }
      }
    }

    // Every receipt from this email is persisted before auto-linking runs
    // once for the batch, so uniqueness is judged over the whole email.
    if (receiptCount > 0) {
      await maybeAutoLink(row.userId, row.senderTrust, createdReceipts)
    }

    if (receiptCount === 0) {
      const reason = email.attachments.length ? 'no-usable-attachment' : 'no-usable-content'
      await prisma.inboundEmail.update({
        where: { id: row.id },
        data: { status: 'IGNORED', ignoredReason: reason, attachmentCount: acceptedAttachments },
      })
      return { status: 'IGNORED', receiptCount: 0 }
    }

    await prisma.inboundEmail.update({
      where: { id: row.id },
      data: { status: 'DONE', receiptCount, attachmentCount: acceptedAttachments },
    })
    return { status: 'DONE', receiptCount }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await prisma.inboundEmail.update({
      where: { id: row.id },
      data: { status: 'FAILED', lastError: message.slice(0, 500) },
    }).catch(() => undefined)
    throw err
  }
}
