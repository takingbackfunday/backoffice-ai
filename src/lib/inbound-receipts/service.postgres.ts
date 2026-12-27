import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { prisma as db } from '@/lib/prisma'
import type { Prisma } from '@/generated/prisma/client'
import { applyAutoLinkPairs, matchReceiptTransactions } from '@/lib/receipt-matching'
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

function euroReceiptData(overrides: Partial<ExtractedReceiptData> = {}): ExtractedReceiptData {
  return {
    vendor: 'Euro Shop', vendorAddress: null, date: '2026-11-02', currency: 'EUR',
    subtotal: null, tax: null, tip: null, total: 63, paymentMethod: null,
    items: [], rawCategory: null,
    ...overrides,
  }
}

async function makeAccount(currency: string) {
  const institution = await db.institutionSchema.create({
    data: { name: `Receipt Match ${currency} ${randomUUID().slice(0, 8)}`, country: 'US', csvMapping: {} },
  })
  return db.account.create({
    data: { userId: f.owner, name: 'Receipt match account', currency, type: 'CHECKING', institutionSchemaId: institution.id },
  })
}

async function makeTx(accountId: string, amount: string, date = '2026-11-02') {
  return db.transaction.create({
    data: {
      accountId, date: new Date(`${date}T12:00:00Z`), amount,
      description: 'Receipt match purchase', tags: [], rawData: {}, duplicateHash: `receipt-match-${randomUUID()}`,
    },
  })
}

async function makeReceipt(input: {
  status?: 'NEEDS_REVIEW' | 'READY' | 'PROCESSING' | 'INVOICED' | 'FAILED'
  extractedData: ExtractedReceiptData
  transactionId?: string
}) {
  return db.receipt.create({
    data: {
      userId: f.owner,
      status: input.status ?? 'NEEDS_REVIEW',
      source: 'UPLOAD',
      transactionId: input.transactionId ?? null,
      extractedData: input.extractedData as unknown as Prisma.InputJsonValue,
      originalHash: `receipt-match-${randomUUID()}`,
      originalSizeKb: 1,
      mimeType: 'image/jpeg',
    },
  })
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(res => { resolve = res })
  return { promise, resolve }
}

// Poll until N backends are queued on the holder's row lock, so the racing
// writer is genuinely contending before the lock is released.
async function waitUntilBlocked(holderPid: number, waiters: number) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const [{ blocked }] = await db.$queryRaw<{ blocked: number }[]>`
      SELECT count(*)::int AS blocked FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'
      AND (${holderPid} = ANY(pg_blocking_pids(pid)) OR pg_blocking_pids(pid) &&
        ARRAY(SELECT pid FROM pg_stat_activity WHERE ${holderPid} = ANY(pg_blocking_pids(pid))))`
    if (blocked >= waiters) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`Timed out waiting for ${waiters} transaction(s) blocked by pid ${holderPid}`)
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

it('auto-links a unique receipt to a newly imported transaction and leaves historical links untouched', async () => {
  const account = await makeAccount('EUR')
  const txNew = await makeTx(account.id, '-63.00')
  const receipt = await makeReceipt({ extractedData: euroReceiptData() })

  const txHistorical = await makeTx(account.id, '-10.00')
  const historicalReceipt = await makeReceipt({
    status: 'READY',
    transactionId: txHistorical.id,
    extractedData: euroReceiptData({ total: 10 }),
  })

  await matchReceiptTransactions(f.owner, [txNew.id])

  expect((await db.receipt.findUnique({ where: { id: receipt.id } }))?.transactionId).toBe(txNew.id)
  expect((await db.receipt.findUnique({ where: { id: historicalReceipt.id } }))?.transactionId)
    .toBe(txHistorical.id)
})

it('links zero when an existing debit and a newly imported debit both match one receipt', async () => {
  const account = await makeAccount('EUR')
  const txExisting = await makeTx(account.id, '-63.00')
  const txNew = await makeTx(account.id, '-63.00')
  const receipt = await makeReceipt({ extractedData: euroReceiptData() })

  await matchReceiptTransactions(f.owner, [txNew.id])

  expect((await db.receipt.findUnique({ where: { id: receipt.id } }))?.transactionId).toBeNull()
  expect(await db.receipt.count({ where: { transactionId: { in: [txExisting.id, txNew.id] } } })).toBe(0)
})

it('regression: Jan 1 target, Jan 2 receipt, and Jan 3 existing debit link zero (±2 transaction envelope)', async () => {
  const account = await makeAccount('EUR')
  const txTarget = await makeTx(account.id, '-63.00', '2026-01-01')
  const txExisting = await makeTx(account.id, '-63.00', '2026-01-03')
  const receipt = await makeReceipt({ extractedData: euroReceiptData({ date: '2026-01-02' }) })

  await matchReceiptTransactions(f.owner, [txTarget.id])

  expect((await db.receipt.findUnique({ where: { id: receipt.id } }))?.transactionId).toBeNull()
  expect(await db.receipt.count({ where: { transactionId: { in: [txTarget.id, txExisting.id] } } })).toBe(0)
})

it('still links the Jan 1 target when the other debit is Jan 4 (outside the Jan 2 receipt ±1 day)', async () => {
  const account = await makeAccount('EUR')
  const txTarget = await makeTx(account.id, '-64.00', '2026-01-01')
  await makeTx(account.id, '-64.00', '2026-01-04')
  const receipt = await makeReceipt({ extractedData: euroReceiptData({ total: 64, date: '2026-01-02' }) })

  await matchReceiptTransactions(f.owner, [txTarget.id])

  expect((await db.receipt.findUnique({ where: { id: receipt.id } }))?.transactionId).toBe(txTarget.id)
})

it('links zero when two receipts match one newly imported debit', async () => {
  const account = await makeAccount('EUR')
  const txNew = await makeTx(account.id, '-63.00')
  const first = await makeReceipt({ extractedData: euroReceiptData() })
  const second = await makeReceipt({ extractedData: euroReceiptData() })

  await matchReceiptTransactions(f.owner, [txNew.id])

  expect((await db.receipt.findUnique({ where: { id: first.id } }))?.transactionId).toBeNull()
  expect((await db.receipt.findUnique({ where: { id: second.id } }))?.transactionId).toBeNull()
})

it('excludes credits, currency mismatches, symbol/missing currencies, and ineligible statuses', async () => {
  const euroAccount = await makeAccount('EUR')
  const gbpAccount = await makeAccount('GBP')

  const creditTx = await makeTx(euroAccount.id, '63.00')
  const creditReceipt = await makeReceipt({ extractedData: euroReceiptData() })

  const gbpTx = await makeTx(gbpAccount.id, '-64.00')
  const gbpMismatchReceipt = await makeReceipt({ extractedData: euroReceiptData({ total: 64 }) })

  const processingTx = await makeTx(euroAccount.id, '-65.00')
  const processingReceipt = await makeReceipt({
    status: 'PROCESSING',
    extractedData: euroReceiptData({ total: 65 }),
  })

  const invoicedTx = await makeTx(euroAccount.id, '-66.00')
  const invoicedReceipt = await makeReceipt({
    status: 'INVOICED',
    extractedData: euroReceiptData({ total: 66 }),
  })

  const noCurrencyTx = await makeTx(euroAccount.id, '-67.00')
  const noCurrencyReceipt = await makeReceipt({
    extractedData: euroReceiptData({ total: 67, currency: null }),
  })

  const symbolTx = await makeTx(euroAccount.id, '-68.00')
  const symbolReceipt = await makeReceipt({
    extractedData: euroReceiptData({ total: 68, currency: '€' }),
  })

  for (const txId of [creditTx.id, gbpTx.id, processingTx.id, invoicedTx.id, noCurrencyTx.id, symbolTx.id]) {
    await matchReceiptTransactions(f.owner, [txId])
  }

  for (const candidate of [creditReceipt, gbpMismatchReceipt, processingReceipt, invoicedReceipt, noCurrencyReceipt, symbolReceipt]) {
    expect((await db.receipt.findUnique({ where: { id: candidate.id } }))?.transactionId).toBeNull()
  }
})

it('links zero when one inbound email carries two identical €63 attachments', async () => {
  const account = await makeAccount('EUR')
  const tx = await makeTx(account.id, '-63.00')
  const recorded = await recordInboundEmail(normalized({
    fromAddress: 'owner@example.com',
    attachmentMeta: [
      { id: 'att-1', filename: 'one.jpg', contentType: 'image/jpeg', size: 10 },
      { id: 'att-2', filename: 'two.jpg', contentType: 'image/jpeg', size: 12 },
    ],
  }), verifiedDeps)
  const deps = makeDeps(
    {
      text: null, html: null,
      attachments: [
        { id: 'att-1', filename: 'one.jpg', contentType: 'image/jpeg', downloadUrl: null },
        { id: 'att-2', filename: 'two.jpg', contentType: 'image/jpeg', downloadUrl: null },
      ],
    },
    { 'att-1': Buffer.from('euro-image-1'), 'att-2': Buffer.from('euro-image-222') },
    euroReceiptData(),
  )

  const result = await processInboundEmail(recorded.inboundEmail!.id, deps)

  expect(result).toEqual({ status: 'DONE', receiptCount: 2 })
  const receipts = await db.receipt.findMany({ where: { userId: f.owner } })
  expect(receipts).toHaveLength(2)
  expect(receipts.every(receipt => receipt.transactionId === null)).toBe(true)
  expect(await db.receipt.count({ where: { transactionId: tx.id } })).toBe(0)
})

it('links at most one of two concurrent writers racing different receipts onto the same transaction', async () => {
  const account = await makeAccount('EUR')
  const tx = await makeTx(account.id, '-63.00')
  const first = await makeReceipt({ extractedData: euroReceiptData() })
  const second = await makeReceipt({ extractedData: euroReceiptData() })

  const [appliedFirst, appliedSecond] = await Promise.all([
    applyAutoLinkPairs(f.owner, [{ receiptId: first.id, transactionId: tx.id }]),
    applyAutoLinkPairs(f.owner, [{ receiptId: second.id, transactionId: tx.id }]),
  ])

  expect(appliedFirst.length + appliedSecond.length).toBe(1)
  expect(await db.receipt.count({ where: { transactionId: tx.id } })).toBe(1)
})

it('concurrent matcher runs for the same new transaction link the receipt only once', async () => {
  const account = await makeAccount('EUR')
  const tx = await makeTx(account.id, '-63.00')
  const receipt = await makeReceipt({ extractedData: euroReceiptData() })

  await Promise.all([
    matchReceiptTransactions(f.owner, [tx.id]),
    matchReceiptTransactions(f.owner, [tx.id]),
  ])

  expect((await db.receipt.findUnique({ where: { id: receipt.id } }))?.transactionId).toBe(tx.id)
  expect(await db.receipt.count({ where: { transactionId: tx.id } })).toBe(1)
})

it('lets a concurrent manual link win over a blocked auto-link write', async () => {
  const account = await makeAccount('EUR')
  const tx = await makeTx(account.id, '-63.00')
  const autoReceipt = await makeReceipt({ extractedData: euroReceiptData() })
  const manualReceipt = await makeReceipt({ extractedData: euroReceiptData() })

  const locked = deferred()
  const release = deferred()
  let holderPid = 0
  const holder = db.$transaction(async txClient => {
    await txClient.$queryRaw`SELECT id FROM "Transaction" WHERE id = ${tx.id} FOR UPDATE`
    const [{ pid }] = await txClient.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
    holderPid = pid
    locked.resolve()
    await release.promise
    await txClient.receipt.update({ where: { id: manualReceipt.id }, data: { transactionId: tx.id } })
  }, { timeout: 30_000 })
  await locked.promise

  const racing = applyAutoLinkPairs(f.owner, [{ receiptId: autoReceipt.id, transactionId: tx.id }])
  racing.catch(() => undefined)
  try {
    await waitUntilBlocked(holderPid, 1)
  } finally {
    release.resolve()
  }
  await holder

  await expect(racing).resolves.toEqual([])
  expect((await db.receipt.findUnique({ where: { id: autoReceipt.id } }))?.transactionId).toBeNull()
  expect((await db.receipt.findUnique({ where: { id: manualReceipt.id } }))?.transactionId).toBe(tx.id)
})
