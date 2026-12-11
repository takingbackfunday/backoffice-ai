/**
 * 1099 readiness service (SDD §3.13) — Prisma loader + vendor/payee writes.
 *
 * The report reads ledger lines (split parents expand, never double-count)
 * for one tax year from the accounts in that year's tax close(s), falling
 * back to all of the owner's accounts, and hands them to the pure compute
 * core. Lines in PERSONAL workspaces are excluded by the core.
 *
 * TINs are ciphertext-only (`taxIdCipher`, purpose `vendor-tin`): the full
 * value is entered in the app and only the last 4 are ever shown back. A
 * legacy plaintext `taxId`, when present, counts as TIN-present for
 * readiness and its last 4 for display until it is replaced by a sealed
 * value (the multi-step plaintext retirement of SDD §2.4 is a later step).
 *
 * Owner-tagged categories (`Category.is1099Trackable`) and per-payee
 * network overrides (`Payee.networkDisposition`) are loaded from the
 * schema columns added in the gap-close step (tree only until its H2
 * prod step is confirmed).
 */
import { prisma } from '@/lib/prisma'
import { NotFoundError } from '@/lib/not-found-error'
import { open, seal } from '@/lib/bank-import/secret-box'
import { loadLedgerLines, type LedgerLineSource } from '@/lib/ledger/ledger-lines'
import { centsFromDecimal } from '@/lib/tax-close/types'
import {
  compute1099Readiness,
  type NetworkDisposition,
  type Tax1099Report,
  type Tax1099VendorInput,
  type TaxClassification,
} from './compute'
import { VENDOR_TIN_PURPOSE } from './config'

export type Tax1099ScopeSource = 'TAX_CLOSE' | 'ALL_ACCOUNTS'

export type Tax1099ReportResult = {
  report: Tax1099Report
  scopeSource: Tax1099ScopeSource
  accountIds: string[]
}

type VendorTinFields = { taxId: string | null; taxIdCipher: string | null }

export function tinStatusOf(vendor: VendorTinFields): 'PRESENT' | 'MISSING' {
  return vendor.taxIdCipher || vendor.taxId ? 'PRESENT' : 'MISSING'
}

/** Last 4 of the stored TIN for app display; never the full value. */
export function tinLast4Of(vendor: VendorTinFields): string | null {
  if (vendor.taxIdCipher) {
    try {
      const digits = open(vendor.taxIdCipher, VENDOR_TIN_PURPOSE).replace(/\D/g, '')
      return digits.length >= 4 ? digits.slice(-4) : null
    } catch {
      return null
    }
  }
  const digits = (vendor.taxId ?? '').replace(/\D/g, '')
  return digits.length >= 4 ? digits.slice(-4) : null
}

/** Vendor row safe to send to the browser: secrets stripped, last-4 added. */
export function serializeVendorForApp<V extends VendorTinFields>(vendor: V) {
  const { taxId, taxIdCipher, ...rest } = vendor
  void taxId
  void taxIdCipher
  return { ...rest, tinStatus: tinStatusOf(vendor), tinLast4: tinLast4Of(vendor) }
}

const dateString = (date: Date) => date.toISOString().slice(0, 10)
const finiteAmount = (amount: unknown) => Number.isFinite(Number(amount))

export async function loadTax1099Report(userId: string, taxYear: number): Promise<Tax1099ReportResult> {
  const closes = await prisma.taxClose.findMany({
    where: { userId, taxYear },
    select: { accountIds: true },
  })
  let accountIds = [...new Set(closes.flatMap((close) => close.accountIds))]
  let scopeSource: Tax1099ScopeSource = 'TAX_CLOSE'
  if (accountIds.length === 0) {
    scopeSource = 'ALL_ACCOUNTS'
    const accounts = await prisma.account.findMany({ where: { userId }, select: { id: true } })
    accountIds = accounts.map((account) => account.id)
  }

  const yearStart = new Date(Date.UTC(taxYear, 0, 1))
  const yearEnd = new Date(Date.UTC(taxYear + 1, 0, 1))

  const [transactions, vendorRows] = await Promise.all([
    accountIds.length === 0
      ? Promise.resolve([])
      : prisma.transaction.findMany({
          where: {
            accountId: { in: accountIds },
            account: { userId },
            date: { gte: yearStart, lt: yearEnd },
          },
          include: {
            splits: {
              select: { id: true, amount: true, categoryId: true, workspaceId: true, sortOrder: true },
            },
          },
        }),
    prisma.vendor.findMany({
      where: { userId },
      select: {
        id: true,
        name: true,
        taxClassification: true,
        isAttorney: true,
        is1099Trackable: true,
        mailingAddress: true,
        taxIdCipher: true,
        taxId: true,
        documents: { where: { fileType: 'W9' }, select: { id: true }, take: 1 },
      },
    }),
  ])

  const vendors: Tax1099VendorInput[] = vendorRows.map((vendor) => ({
    id: vendor.id,
    name: vendor.name,
    taxClassification: vendor.taxClassification as TaxClassification,
    isAttorney: vendor.isAttorney,
    is1099Trackable: vendor.is1099Trackable,
    hasMailingAddress: Boolean(vendor.mailingAddress?.trim()),
    tinStatus: tinStatusOf(vendor),
    hasW9: vendor.documents.length > 0,
  }))
  const sources: LedgerLineSource[] = []
  const accountTypeById = new Map<string, string>()
  for (const tx of transactions) {
    if (!finiteAmount(tx.amount) || tx.splits.some((split) => !finiteAmount(split.amount))) continue
    sources.push({
      transactionId: tx.id,
      accountId: tx.accountId,
      date: dateString(tx.date),
      amountCents: centsFromDecimal(tx.amount),
      categoryId: tx.categoryId,
      workspaceId: tx.workspaceId,
      payeeId: tx.payeeId,
      description: tx.description,
      splits: tx.splits.map((split) => ({
        id: split.id,
        amountCents: centsFromDecimal(split.amount),
        categoryId: split.categoryId,
        workspaceId: split.workspaceId,
        sortOrder: split.sortOrder,
      })),
    })
  }
  const accounts = await prisma.account.findMany({
    where: { id: { in: accountIds }, userId },
    select: { id: true, type: true },
  })
  for (const account of accounts) accountTypeById.set(account.id, account.type)

  const ledgerLines = loadLedgerLines(sources)

  const categoryIds = [...new Set(ledgerLines.flatMap((l) => (l.categoryId ? [l.categoryId] : [])))]
  const payeeIds = [...new Set(ledgerLines.flatMap((l) => (l.payeeId ? [l.payeeId] : [])))]
  const workspaceIds = [...new Set(ledgerLines.flatMap((l) => (l.workspaceId ? [l.workspaceId] : [])))]
  const transactionIds = [...new Set(ledgerLines.map((l) => l.transactionId))]

  const [categoryRows, payeeRows, workspaceRows, billRows] = await Promise.all([
    categoryIds.length === 0
      ? Promise.resolve([])
      : prisma.category.findMany({
          where: { id: { in: categoryIds }, userId },
          select: { id: true, statementRole: true, is1099Trackable: true, group: { select: { name: true } } },
        }),
    payeeIds.length === 0
      ? Promise.resolve([])
      : prisma.payee.findMany({
          where: { id: { in: payeeIds }, userId },
          select: { id: true, name: true, vendorId: true, networkDisposition: true },
        }),
    workspaceIds.length === 0
      ? Promise.resolve([])
      : prisma.workspace.findMany({
          where: { id: { in: workspaceIds }, userId },
          select: { id: true, accountingRole: true },
        }),
    transactionIds.length === 0
      ? Promise.resolve([])
      : prisma.bill.findMany({
          where: { transactionId: { in: transactionIds }, vendor: { userId } },
          select: { transactionId: true, vendorId: true },
        }),
  ])

  const categoryById = new Map(categoryRows.map((c) => [c.id, c]))
  const payeeById = new Map(payeeRows.map((p) => [p.id, p]))
  const personalWorkspaceIds = new Set(
    workspaceRows.filter((w) => w.accountingRole === 'PERSONAL').map((w) => w.id),
  )
  const billVendorByTransaction = new Map(
    billRows.flatMap((b) => (b.transactionId ? [[b.transactionId, b.vendorId] as const] : [])),
  )

  const report = compute1099Readiness({
    taxYear,
    vendors,
    lines: ledgerLines.map((line) => {
      const category = line.categoryId ? categoryById.get(line.categoryId) : undefined
      const payee = line.payeeId ? payeeById.get(line.payeeId) : undefined
      const billVendorId = billVendorByTransaction.get(line.transactionId) ?? null
      return {
        lineId: line.lineId,
        date: line.date,
        amountCents: line.amountCents,
        categoryId: line.categoryId,
        categoryGroupName: category?.group.name ?? null,
        statementRole: category?.statementRole ?? null,
        accountType: accountTypeById.get(line.accountId) ?? '',
        description: line.description,
        payeeId: line.payeeId,
        payeeName: payee?.name ?? null,
        payeeVendorId: payee?.vendorId ?? null,
        billVendorId,
        workspaceIsPersonal: line.workspaceId ? personalWorkspaceIds.has(line.workspaceId) : false,
      }
    }),
    ownerTaggedCategoryIds: new Set(categoryRows.filter((c) => c.is1099Trackable).map((c) => c.id)),
    networkOverridesByPayeeId: Object.fromEntries(
      payeeRows
        .filter((p) => p.networkDisposition !== null)
        .map((p) => [p.id, p.networkDisposition as NetworkDisposition]),
    ),
  })

  return { report, scopeSource, accountIds }
}

export type VendorTaxProfileFields = {
  taxClassification?: TaxClassification
  isAttorney?: boolean
  is1099Trackable?: boolean
  mailingAddress?: string | null
}

export class VendorTaxProfileError extends Error {
  constructor(message: string, readonly status = 400, readonly code?: string, readonly existingVendorId?: string | null) {
    super(message)
  }
}

export type CreateVendorTaxProfileInput = {
  name: string
  taxClassification?: TaxClassification
  isAttorney?: boolean
  is1099Trackable?: boolean
  mailingAddress?: string | null
  specialty?: string | null
  notes?: string | null
  linkPayeeId?: string
  allowDuplicateName?: boolean
}

/**
 * Create an owned vendor for MCP (MX-R1.2). Deliberately has no TIN field:
 * `taxId`/`taxIdCipher` are never set here, so `tinStatus` is always
 * 'MISSING' and TIN entry stays app-only. An optional `linkPayeeId` is linked
 * atomically in the same transaction; a payee already linked to any vendor
 * is rejected rather than silently re-linked.
 */
export async function createVendorTaxProfile(
  userId: string,
  input: CreateVendorTaxProfileInput,
): Promise<{
  id: string
  name: string
  taxClassification: TaxClassification
  isAttorney: boolean
  is1099Trackable: boolean
  mailingAddress: string | null
  tinStatus: 'PRESENT' | 'MISSING'
  linkedPayeeId: string | null
}> {
  const name = input.name.trim()
  if (!name) throw new VendorTaxProfileError('Vendor name is required.', 400)
  if (!input.allowDuplicateName) {
    const existing = await prisma.vendor.findFirst({
      where: { userId, name: { equals: name, mode: 'insensitive' } }, select: { id: true },
    })
    if (existing) {
      throw new VendorTaxProfileError(
        `A vendor named "${name}" already exists. Link the payee to the existing vendor instead, or pass allowDuplicateName: true to create a duplicate.`,
        409, 'DUPLICATE_VENDOR_NAME', existing.id)
    }
  }
  const mailingAddress = input.mailingAddress?.trim() ? input.mailingAddress.trim() : null
  const specialty = input.specialty?.trim() ? input.specialty.trim() : null
  const notes = input.notes?.trim() ? input.notes.trim() : null
  const createVendor = (
    exec: Pick<typeof prisma, 'vendor'>,
  ) => exec.vendor.create({
    data: {
      userId, name,
      taxClassification: input.taxClassification ?? 'UNKNOWN',
      isAttorney: input.isAttorney ?? false,
      is1099Trackable: input.is1099Trackable ?? true,
      mailingAddress, specialty, notes,
    },
    select: {
      id: true, name: true, taxClassification: true, isAttorney: true, is1099Trackable: true,
      mailingAddress: true, taxIdCipher: true, taxId: true,
    },
  })
  const shape = (vendor: Awaited<ReturnType<typeof createVendor>>, linkedPayeeId: string | null) => ({
    id: vendor.id,
    name: vendor.name,
    taxClassification: vendor.taxClassification as TaxClassification,
    isAttorney: vendor.isAttorney,
    is1099Trackable: vendor.is1099Trackable,
    mailingAddress: vendor.mailingAddress,
    tinStatus: tinStatusOf(vendor),
    linkedPayeeId,
  })
  if (input.linkPayeeId) {
    const linkedPayeeId = input.linkPayeeId
    return prisma.$transaction(async tx => {
      const payee = await tx.payee.findFirst({ where: { id: linkedPayeeId, userId }, select: { id: true, vendorId: true } })
      if (!payee) throw new NotFoundError('Payee not found')
      if (payee.vendorId) {
        throw new VendorTaxProfileError('That payee is already linked to a vendor. Unlink it first or link it to that vendor.', 409, 'PAYEE_ALREADY_LINKED')
      }
      const vendor = await createVendor(tx)
      await tx.payee.update({ where: { id: payee.id }, data: { vendorId: vendor.id } })
      return shape(vendor, payee.id)
    })
  }
  return shape(await createVendor(prisma), null)
}

type VendorTaxRow = {
  id: string
  name: string
  taxClassification: string
  isAttorney: boolean
  is1099Trackable: boolean
  mailingAddress: string | null
} & VendorTinFields

/** Discovery shape for vendor lists: TIN presence only, never digits or the mailing address. */
export function vendorTaxSummary(row: VendorTaxRow) {
  return {
    id: row.id,
    name: row.name,
    taxClassification: row.taxClassification as TaxClassification,
    isAttorney: row.isAttorney,
    is1099Trackable: row.is1099Trackable,
    tinStatus: tinStatusOf(row),
  }
}

const vendorTaxSelect = {
  id: true,
  name: true,
  taxClassification: true,
  isAttorney: true,
  is1099Trackable: true,
  mailingAddress: true,
  taxIdCipher: true,
  taxId: true,
} as const

/** List owned vendors for MCP discovery, ordered by name. No TIN digits or addresses. */
export async function listVendorTaxProfiles(
  userId: string,
  window: { skip: number; take: number },
) {
  const rows = await prisma.vendor.findMany({
    where: { userId },
    select: vendorTaxSelect,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    ...window,
  })
  return rows.map(vendorTaxSummary)
}

/** Read one owned vendor's tax profile; mirrors `updateVendorTaxProfile` without writing. */
export async function getVendorTaxProfile(
  userId: string,
  vendorId: string,
): Promise<{
  id: string
  name: string
  taxClassification: TaxClassification
  isAttorney: boolean
  is1099Trackable: boolean
  mailingAddress: string | null
  tinStatus: 'PRESENT' | 'MISSING'
}> {
  const row = await prisma.vendor.findFirst({ where: { id: vendorId, userId }, select: vendorTaxSelect })
  if (!row) throw new NotFoundError('Vendor not found')
  return { ...vendorTaxSummary(row), mailingAddress: row.mailingAddress }
}

/** Link (or unlink, with null) an owned payee to an owned vendor. */
export async function linkPayeeToVendor(
  userId: string,
  payeeId: string,
  vendorId: string | null,
): Promise<{ payeeId: string; vendorId: string | null }> {
  const payee = await prisma.payee.findFirst({ where: { id: payeeId, userId }, select: { id: true } })
  if (!payee) throw new NotFoundError('Payee not found')
  if (vendorId !== null) {
    const vendor = await prisma.vendor.findFirst({ where: { id: vendorId, userId }, select: { id: true } })
    if (!vendor) throw new NotFoundError('Vendor not found')
  }
  await prisma.payee.update({ where: { id: payeeId }, data: { vendorId } })
  return { payeeId, vendorId }
}

/** Update an owned vendor's 1099 tax profile. Never accepts a TIN. */
export async function updateVendorTaxProfile(
  userId: string,
  vendorId: string,
  fields: VendorTaxProfileFields,
): Promise<{
  id: string
  name: string
  taxClassification: TaxClassification
  isAttorney: boolean
  is1099Trackable: boolean
  mailingAddress: string | null
  tinStatus: 'PRESENT' | 'MISSING'
}> {
  const existing = await prisma.vendor.findFirst({ where: { id: vendorId, userId }, select: { id: true } })
  if (!existing) throw new NotFoundError('Vendor not found')
  const updated = await prisma.vendor.update({
    where: { id: vendorId },
    data: {
      ...(fields.taxClassification !== undefined && { taxClassification: fields.taxClassification }),
      ...(fields.isAttorney !== undefined && { isAttorney: fields.isAttorney }),
      ...(fields.is1099Trackable !== undefined && { is1099Trackable: fields.is1099Trackable }),
      ...(fields.mailingAddress !== undefined && {
        mailingAddress: fields.mailingAddress?.trim() ? fields.mailingAddress.trim() : null,
      }),
    },
    select: {
      id: true,
      name: true,
      taxClassification: true,
      isAttorney: true,
      is1099Trackable: true,
      mailingAddress: true,
      taxIdCipher: true,
      taxId: true,
    },
  })
  return {
    id: updated.id,
    name: updated.name,
    taxClassification: updated.taxClassification as TaxClassification,
    isAttorney: updated.isAttorney,
    is1099Trackable: updated.is1099Trackable,
    mailingAddress: updated.mailingAddress,
    tinStatus: tinStatusOf(updated),
  }
}

/**
 * Set or clear an owned vendor's TIN (app-only). A non-empty value is sealed
 * under the `vendor-tin` purpose and replaces any legacy plaintext; null
 * clears both. Returns the sanitized vendor row.
 */
export async function updateVendorTin(userId: string, vendorId: string, tin: string | null) {
  const existing = await prisma.vendor.findFirst({ where: { id: vendorId, userId }, select: { id: true } })
  if (!existing) throw new NotFoundError('Vendor not found')
  const cleaned = tin?.trim() ? tin.trim() : null
  const updated = await prisma.vendor.update({
    where: { id: vendorId },
    data: {
      taxIdCipher: cleaned ? seal(cleaned, VENDOR_TIN_PURPOSE) : null,
      taxId: null,
    },
  })
  return serializeVendorForApp(updated)
}
