import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { prisma as db } from '@/lib/prisma'
import type { ExtractedReceiptData } from '@/lib/ocr/extract-receipt'
import {
  getInboundAlias, processInboundEmail, recordInboundEmail, rotateInboundAlias,
  type InboundProcessDeps,
} from './service'
import { hashToken, type NormalizedInboundWebhook } from './routing'
import type { FetchedReceivedEmail } from './resend'

// Only included by the opt-in config, which validates the explicit URL.
vi.mock('@/lib/prisma', async () => {
  const { PrismaClient } = await import('@/generated/prisma/client')
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.INBOUND_TEST_DATABASE_URL! }),
  })
  return { prisma }
})

process.env.ENCRYPTION_SECRET ||= 'inbound-postgres-test-secret'

const verifiedDeps = {
  verifiedSenderEmails: async (userId: string) =>
    new Set(userId === f.owner ? ['owner@example.com'] : []),
}

function extracted(overrides: Partial<ExtractedReceiptData> = {}): ExtractedReceiptData {
  return {
    vendor: 'Owner Vendor', vendorAddress: null, date: '2026-11-02', currency: 'USD',
    subtotal: null, tax: null, tip: null, total: 48, paymentMethod: null,
    items: [], rawCategory: null,
    ...overrides,
  }
}

function makeDeps(
  email: FetchedReceivedEmail,
  buffers: Record<string, Buffer>,
  data: ExtractedReceiptData,
): InboundProcessDeps {
  return {
    fetchEmail: async () => email,
    fetchAttachment: async (_emailId, att) => {
      const buffer = buffers[att.id]
      if (!buffer) throw new Error(`missing fixture attachment ${att.id}`)
      return buffer
    },
    extractImage: async () => data,
    extractPdf: async () => data,
    extractText: async () => data,
    storeOriginal: async ({ buffer }) => ({ key: `fixture-key-${buffer.length}` }),
    makeThumbnail: async () => null,
  }
}

let f: Awaited<ReturnType<typeof seed>>
async function seed() {
  const token = randomUUID().replaceAll('-', '').slice(0, 12)
  const owner = `owner-${token}`
  const foreign = `foreign-${token}`

  const institution = await db.institutionSchema.create({
    data: { name: `Inbound Test ${token}`, country: 'US', csvMapping: {} },
  })
  const account = await db.account.create({
    data: { userId: owner, name: 'Owner account', currency: 'USD', type: 'CHECKING', institutionSchemaId: institution.id },
  })
  const tx = await db.transaction.create({
    data: {
      accountId: account.id, date: new Date('2026-11-02T12:00:00Z'), amount: '-48.00',
      description: 'Owner Vendor payment', tags: [], rawData: {}, duplicateHash: `inbound-${token}`,
    },
  })
  const vendor = await db.vendor.create({ data: { userId: owner, name: 'Owner Vendor' } })
  const aliasInfo = await getInboundAlias(owner)
  const ownerToken = aliasInfo.address.split('+')[1].split('@')[0]

  return { token, owner, foreign, account, tx, vendor, ownerToken, aliasInfo }
}

function normalized(overrides: Partial<NormalizedInboundWebhook> = {}): NormalizedInboundWebhook {
  return {
    providerEmailId: `em-${f.token}-${randomUUID().slice(0, 8)}`,
    fromAddress: 'shop@example.com',
    to: [`receipts+${f.ownerToken}@inbound.backoffice.cv`],
    cc: [],
    receivedFor: [],
    subject: 'Your receipt',
    attachmentMeta: [],
    ...overrides,
  }
}

beforeEach(async () => { f = await seed() })
afterAll(() => db.$disconnect())

it('routes by received_for token, dedupes webhook retries, and ignores unknown tokens', async () => {
  const first = await recordInboundEmail(normalized(), verifiedDeps)
  expect(first.routed).toBe(true)
  expect(first.duplicate).toBe(false)
  expect(first.inboundEmail?.status).toBe('RECEIVED')

  const payload = normalized()
  const record = await recordInboundEmail(payload, verifiedDeps)
  const retry = await recordInboundEmail(payload, verifiedDeps)
  expect(record.duplicate).toBe(false)
  expect(retry.duplicate).toBe(true)
  expect(retry.inboundEmail?.id).toBe(record.inboundEmail?.id)

  const unknown = await recordInboundEmail(normalized({
    to: ['receipts+not-a-real-token@inbound.backoffice.cv'],
  }), verifiedDeps)
  expect(unknown.routed).toBe(false)
  expect(unknown.inboundEmail).toBeNull()
})

it('accepts the previous token during grace and rejects it after expiry', async () => {
  const oldToken = f.ownerToken
  await rotateInboundAlias(f.owner)
  const duringGrace = await recordInboundEmail(normalized({
    to: [`receipts+${oldToken}@inbound.backoffice.cv`],
  }), verifiedDeps)
  expect(duringGrace.routed).toBe(true)

  await db.inboundReceiptAlias.update({
    where: { userId: f.owner },
    data: { previousValidUntil: new Date(Date.now() - 1000) },
  })
  const expired = await recordInboundEmail(normalized({
    to: [`receipts+${oldToken}@inbound.backoffice.cv`],
  }), verifiedDeps)
  expect(expired.routed).toBe(false)
})

it('ignores mail beyond the 50/day alias limit', async () => {
  for (let i = 0; i < 50; i++) {
    await db.inboundEmail.create({
      data: {
        userId: f.owner,
        providerEmailId: `em-limit-${f.token}-${i}`,
        receivedAt: new Date(),
        fromAddress: 'shop@example.com',
        senderTrust: 'UNVERIFIED',
      },
    })
  }
  const result = await recordInboundEmail(normalized(), verifiedDeps)
  expect(result.routed).toBe(true)
  expect(result.inboundEmail?.status).toBe('IGNORED')
  const row = await db.inboundEmail.findUnique({ where: { id: result.inboundEmail!.id } })
  expect(row?.ignoredReason).toBe('daily-limit-exceeded')
})

it('processes an image attachment into a NEEDS_REVIEW receipt; unverified senders never auto-link', async () => {
  const recorded = await recordInboundEmail(normalized({
    attachmentMeta: [{ id: 'att-1', filename: 'receipt.jpg', contentType: 'image/jpeg', size: 2048 }],
  }), verifiedDeps)
  const deps = makeDeps(
    {
      text: null, html: null,
      attachments: [{ id: 'att-1', filename: 'receipt.jpg', contentType: 'image/jpeg', downloadUrl: 'https://example.invalid/x' }],
    },
    { 'att-1': Buffer.from('fake-jpeg-bytes') },
    extracted(),
  )
  const result = await processInboundEmail(recorded.inboundEmail!.id, deps)
  expect(result).toEqual({ status: 'DONE', receiptCount: 1 })

  const receipts = await db.receipt.findMany({ where: { userId: f.owner } })
  expect(receipts).toHaveLength(1)
  expect(receipts[0]).toMatchObject({ source: 'EMAIL', status: 'NEEDS_REVIEW', mimeType: 'image/jpeg', transactionId: null })
  expect(receipts[0].originalFileKey).toBeTruthy()

  // Invoice-shaped with an existing vendor -> draft EMAIL bill.
  const bills = await db.bill.findMany({ where: { userId: f.owner } })
  expect(bills).toHaveLength(1)
  expect(bills[0]).toMatchObject({ source: 'EMAIL', status: 'RECEIVED', vendorId: f.vendor.id, workOrderId: null })
  expect(Number(bills[0].amount)).toBe(48)

  // Reprocessing is a no-op (DONE short-circuit) — no duplicate receipts.
  const again = await processInboundEmail(recorded.inboundEmail!.id, deps)
  expect(again).toEqual({ status: 'DONE', receiptCount: 1 })
  expect(await db.receipt.count({ where: { userId: f.owner } })).toBe(1)
})

it('auto-links HIGH matches only for verified senders, and skips bills for unknown vendors', async () => {
  const recorded = await recordInboundEmail(normalized({
    fromAddress: 'owner@example.com',
    attachmentMeta: [{ id: 'att-1', filename: 'receipt.jpg', contentType: 'image/jpeg', size: 10 }],
  }), verifiedDeps)
  const row = await db.inboundEmail.findUnique({ where: { id: recorded.inboundEmail!.id } })
  expect(row?.senderTrust).toBe('OWNER_VERIFIED')

  const deps = makeDeps(
    {
      text: null, html: null,
      attachments: [{ id: 'att-1', filename: 'receipt.jpg', contentType: 'image/jpeg', downloadUrl: null }],
    },
    { 'att-1': Buffer.from('fake-jpeg-2') },
    extracted({ vendor: 'Stranger Inc' }),
  )
  await processInboundEmail(recorded.inboundEmail!.id, deps)

  const receipt = await db.receipt.findFirst({ where: { userId: f.owner } })
  expect(receipt?.transactionId).toBe(f.tx.id)
  expect(await db.bill.count({ where: { userId: f.owner } })).toBe(0)
})

it('shows Gmail forwarding confirmations as ignored, never processed', async () => {
  const recorded = await recordInboundEmail(normalized({
    fromAddress: 'forwarding-noreply@google.com',
    subject: 'Gmail forwarding confirmation',
  }), verifiedDeps)
  const deps = makeDeps({ text: 'code 123456', html: null, attachments: [] }, {}, extracted())
  const result = await processInboundEmail(recorded.inboundEmail!.id, deps)
  expect(result.status).toBe('IGNORED')
  const row = await db.inboundEmail.findUnique({ where: { id: recorded.inboundEmail!.id } })
  expect(row?.ignoredReason).toBe('gmail-forwarding-confirmation')
  expect(await db.receipt.count({ where: { userId: f.owner } })).toBe(0)
})

it('skips oversize attachments and falls back to a body-only receipt', async () => {
  const recorded = await recordInboundEmail(normalized({
    attachmentMeta: [{ id: 'att-big', filename: 'huge.pdf', contentType: 'application/pdf', size: 11 * 1024 * 1024 }],
  }), verifiedDeps)
  const deps = makeDeps(
    {
      text: 'Total: 48.00 at Owner Vendor on 2026-11-02', html: null,
      attachments: [{ id: 'att-big', filename: 'huge.pdf', contentType: 'application/pdf', downloadUrl: null }],
    },
    { 'att-big': Buffer.alloc(10 * 1024 * 1024 + 1) },
    extracted(),
  )
  const result = await processInboundEmail(recorded.inboundEmail!.id, deps)
  expect(result).toEqual({ status: 'DONE', receiptCount: 1 })
  const receipt = await db.receipt.findFirst({ where: { userId: f.owner } })
  expect(receipt?.mimeType).toBe('text/plain')
})

it('stores the alias token only as a hash plus sealed cipher', async () => {
  const alias = await db.inboundReceiptAlias.findUnique({ where: { userId: f.owner } })
  expect(alias?.tokenHash).toBe(hashToken(f.ownerToken))
  expect(alias?.tokenCipher).not.toContain(f.ownerToken)
})
