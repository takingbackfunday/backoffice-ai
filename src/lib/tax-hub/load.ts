import { prisma } from '@/lib/prisma'
import { toDisplay } from '@/lib/money'
import { loadLiveReview } from '@/lib/tax-close/review-live-data'
import type { LiveReview } from '@/lib/tax-close/review-live'
import { reviewStateSchema, summarizeReviewProgress } from '@/lib/tax-close/review-progress'
import { tax1099Enabled } from '@/lib/tax-1099/config'
import { loadTax1099Report, serializeVendorForApp } from '@/lib/tax-1099/service'
import { Tax1099Error } from '@/lib/tax-1099/thresholds'
import type { Tax1099Status } from '@/lib/tax-1099/compute'
import { financialStatementsEnabled } from '@/lib/financial-statements/config'
import { periodLocksEnabled } from '@/lib/period-locks/guard'

export type TaxHubIntake = {
  taxYear: number
  revision: string
  answerCount: number
  updatedAt: string
}

export type TaxHubPeriod = {
  id: string
  accountId: string
  period: string
  status: string
  sourceEvidence: string | null
}

export type TaxHubSnapshot = {
  id: string
  revision: number
  isDraft: boolean
  createdAt: string
}

export type TaxHubReviewSummary = {
  stages: Array<{ id: string; label: string; reviewed: boolean; pending: number; forPreparer: number }>
  nextStage: string | null
}

export type TaxHubClose = {
  id: string
  taxYear: number
  status: string
  accountIds: string[]
  createdAt: string
  periods: TaxHubPeriod[]
  snapshots: TaxHubSnapshot[]
  reviewSummary: TaxHubReviewSummary | null
  liveReview: LiveReview | null
}

export type Tax1099Summary = {
  counts: Record<Tax1099Status, number>
  totals: { candidateCents: number; readyCents: number; rowCount: number }
  error: string | null
}

export type TaxHubStatementSet = {
  id: string
  entityName: string
  status: string
  updatedAt: string
  snapshots: TaxHubSnapshot[]
}

export type TaxHubVendorDocument = {
  id: string
  fileType: string
  fileName: string
  fileUrl: string
  expiresAt: string | null
  createdAt: string
}

export type TaxHubVendor = {
  id: string
  name: string
  taxClassification: string
  isAttorney: boolean
  is1099Trackable: boolean
  mailingAddress: string | null
  tinStatus: 'PRESENT' | 'MISSING'
  tinLast4: string | null
  hasW9: boolean
  documents: TaxHubVendorDocument[]
}

export type TaxHubBill = {
  id: string
  billNumber: string | null
  amount: number
  issueDate: string
  fileUrl: string | null
  fileName: string | null
  vendor: { id: string; name: string } | null
}

export type TaxHubReceipt = {
  id: string
  status: string
  source: string
  thumbnailUrl: string | null
  createdAt: string
}

export type TaxHubImportBatch = {
  id: string
  filename: string
  rowCount: number
  createdAt: string
  account: { id: string; name: string }
}

export type TaxHubData = {
  taxYear: number
  availableYears: number[]
  intake: TaxHubIntake | null
  closes: TaxHubClose[]
  accountsById: Record<string, string>
  isTax1099Enabled: boolean
  report1099: Tax1099Summary | null
  isStatementsEnabled: boolean
  financialSets: TaxHubStatementSet[]
  isPeriodLocksEnabled: boolean
  periodLock: { lockedThroughDate: string } | null
  importBatches: TaxHubImportBatch[]
  vendors: TaxHubVendor[]
  bills: TaxHubBill[]
  receipts: TaxHubReceipt[]
  receiptCount: number
}

const EMPTY_1099_COUNTS: Record<Tax1099Status, number> = {
  READY: 0, MISSING_W9: 0, MISSING_TIN: 0, MISSING_ADDRESS: 0,
  UNKNOWN_CLASSIFICATION: 0, UNLINKED_PAYEE_REVIEW: 0, BELOW_THRESHOLD: 0, EXEMPT: 0,
}

function answerCountOf(answers: unknown): number {
  if (answers && typeof answers === 'object' && !Array.isArray(answers)) {
    return Object.keys(answers).length
  }
  return 0
}

/**
 * Load everything the /tax hub renders for one owner and tax year.
 *
 * `taxYear === null` resolves to the latest existing close year, falling
 * back to the current UTC year minus one. Every query is owner-scoped by
 * `userId`. This module reads only non-ledger models and delegates the
 * ledger-aware 1099 report to the existing tax-1099 service, so it stays
 * out of the bulk Transaction-read inventory entirely.
 */
export async function loadTaxHubData(userId: string, taxYear: number | null): Promise<TaxHubData> {
  const yearStart = taxYear !== null ? new Date(Date.UTC(taxYear, 0, 1)) : null
  const [latestClose, intakeProfileMaybe, closeYears, intakeYears] = await Promise.all([
    prisma.taxClose.findFirst({
      where: { userId },
      orderBy: { taxYear: 'desc' },
      select: { taxYear: true },
    }),
    taxYear !== null
      ? prisma.taxIntakeProfile.findUnique({
          where: { userId_taxYear: { userId, taxYear } },
          select: { taxYear: true, revision: true, answers: true, updatedAt: true },
        })
      : Promise.resolve(null),
    prisma.taxClose.findMany({ where: { userId }, select: { taxYear: true } }),
    prisma.taxIntakeProfile.findMany({ where: { userId }, select: { taxYear: true } }),
  ])

  const resolvedYear = taxYear ?? latestClose?.taxYear ?? new Date().getUTCFullYear() - 1
  const start = yearStart ?? new Date(Date.UTC(resolvedYear, 0, 1))
  const end = new Date(Date.UTC(resolvedYear + 1, 0, 1))
  const availableYears = [...new Set([
    ...closeYears.map((row) => row.taxYear),
    ...intakeYears.map((row) => row.taxYear),
    resolvedYear,
  ])].sort((a, b) => b - a)

  const intakeRow = taxYear !== null
    ? intakeProfileMaybe
    : await prisma.taxIntakeProfile.findUnique({
        where: { userId_taxYear: { userId, taxYear: resolvedYear } },
        select: { taxYear: true, revision: true, answers: true, updatedAt: true },
      })

  const isTax1099Enabled = tax1099Enabled()
  const isStatementsEnabled = financialStatementsEnabled(userId)
  const isPeriodLocksEnabled = periodLocksEnabled()

  const [closeRows, accounts, periodLockRow, importBatchRows, vendorRows, billRows, receiptRows, receiptCount, statementRows] =
    await Promise.all([
      prisma.taxClose.findMany({
        where: { userId, taxYear: resolvedYear },
        orderBy: { createdAt: 'desc' },
        include: {
          statements: { select: { id: true, accountId: true, period: true, status: true, sourceEvidence: true } },
          snapshots: {
            orderBy: { revision: 'desc' },
            select: { id: true, revision: true, isDraft: true, createdAt: true },
          },
          reviewProgress: { select: { revision: true, state: true } },
        },
      }),
      prisma.account.findMany({ where: { userId }, select: { id: true, name: true, currency: true } }),
      isPeriodLocksEnabled
        ? prisma.periodLock.findUnique({ where: { userId }, select: { lockedThroughDate: true } })
        : Promise.resolve(null),
      prisma.importBatch.findMany({
        where: { account: { userId } },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          id: true,
          filename: true,
          rowCount: true,
          createdAt: true,
          account: { select: { id: true, name: true } },
        },
      }),
      prisma.vendor.findMany({
        where: { userId },
        orderBy: { name: 'asc' },
        include: {
          documents: {
            orderBy: { createdAt: 'desc' },
            select: { id: true, fileType: true, fileName: true, fileUrl: true, expiresAt: true, createdAt: true },
          },
        },
      }),
      prisma.bill.findMany({
        where: {
          userId,
          fileUrl: { not: null },
          issueDate: { gte: start, lt: end },
        },
        orderBy: { issueDate: 'desc' },
        take: 50,
        select: {
          id: true,
          billNumber: true,
          amount: true,
          issueDate: true,
          fileUrl: true,
          fileName: true,
          vendor: { select: { id: true, name: true } },
        },
      }),
      prisma.receipt.findMany({
        where: { userId, createdAt: { gte: start, lt: end } },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: { id: true, status: true, source: true, thumbnailUrl: true, createdAt: true },
      }),
      prisma.receipt.count({ where: { userId, createdAt: { gte: start, lt: end } } }),
      isStatementsEnabled
        ? prisma.financialStatementSet.findMany({
            where: { userId, fiscalYear: resolvedYear },
            orderBy: { updatedAt: 'desc' },
            include: {
              snapshots: {
                orderBy: { revision: 'desc' },
                select: { id: true, revision: true, isDraft: true, createdAt: true },
              },
            },
          })
        : Promise.resolve([]),
    ])

  const closes: TaxHubClose[] = await Promise.all(closeRows.map(async (close) => {
    let liveReview: LiveReview | null = null
    try {
      liveReview = await loadLiveReview(userId, close.id)
    } catch {
      liveReview = null
    }
    let reviewSummary: TaxHubReviewSummary | null = null
    if (close.reviewProgress) {
      const parsed = reviewStateSchema.safeParse(close.reviewProgress.state)
      if (parsed.success) reviewSummary = summarizeReviewProgress(parsed.data)
    }
    return {
      id: close.id,
      taxYear: close.taxYear,
      status: close.status,
      accountIds: close.accountIds,
      createdAt: close.createdAt.toISOString(),
      periods: close.statements.map((period) => ({ ...period })),
      snapshots: close.snapshots.map((snapshot) => ({
        ...snapshot,
        createdAt: snapshot.createdAt.toISOString(),
      })),
      reviewSummary,
      liveReview,
    }
  }))

  let report1099: TaxHubData['report1099'] = null
  if (isTax1099Enabled) {
    try {
      const { report } = await loadTax1099Report(userId, resolvedYear)
      const counts = { ...EMPTY_1099_COUNTS }
      for (const row of report.rows) counts[row.status] += 1
      report1099 = {
        counts,
        totals: {
          candidateCents: report.totals.candidateCents,
          readyCents: report.totals.readyCents,
          rowCount: report.totals.rowCount,
        },
        error: null,
      }
    } catch (err) {
      report1099 = {
        counts: { ...EMPTY_1099_COUNTS },
        totals: { candidateCents: 0, readyCents: 0, rowCount: 0 },
        error: err instanceof Tax1099Error ? err.message : err instanceof Error ? err.message : '1099 report unavailable',
      }
    }
  }

  const vendors: TaxHubVendor[] = vendorRows.map((vendor) => {
    const serialized = serializeVendorForApp(vendor)
    return {
      id: serialized.id,
      name: serialized.name,
      taxClassification: serialized.taxClassification,
      isAttorney: serialized.isAttorney,
      is1099Trackable: serialized.is1099Trackable,
      mailingAddress: serialized.mailingAddress,
      tinStatus: serialized.tinStatus,
      tinLast4: serialized.tinLast4,
      hasW9: vendor.documents.some((doc) => doc.fileType === 'W9'),
      documents: vendor.documents.map((doc) => ({
        id: doc.id,
        fileType: doc.fileType,
        fileName: doc.fileName,
        fileUrl: doc.fileUrl,
        expiresAt: doc.expiresAt ? doc.expiresAt.toISOString() : null,
        createdAt: doc.createdAt.toISOString(),
      })),
    }
  })

  return {
    taxYear: resolvedYear,
    availableYears,
    intake: intakeRow
      ? {
          taxYear: intakeRow.taxYear,
          revision: intakeRow.revision,
          answerCount: answerCountOf(intakeRow.answers),
          updatedAt: intakeRow.updatedAt.toISOString(),
        }
      : null,
    closes,
    accountsById: Object.fromEntries(accounts.map((account) => [account.id, account.name])),
    isTax1099Enabled,
    report1099,
    isStatementsEnabled,
    financialSets: statementRows.map((set) => ({
      id: set.id,
      entityName: set.entityName,
      status: set.status,
      updatedAt: set.updatedAt.toISOString(),
      snapshots: set.snapshots.map((snapshot) => ({
        ...snapshot,
        createdAt: snapshot.createdAt.toISOString(),
      })),
    })),
    isPeriodLocksEnabled,
    periodLock: periodLockRow
      ? { lockedThroughDate: periodLockRow.lockedThroughDate.toISOString().slice(0, 10) }
      : null,
    importBatches: importBatchRows.map((batch) => ({
      ...batch,
      createdAt: batch.createdAt.toISOString(),
    })),
    vendors,
    bills: billRows.map((bill) => ({
      id: bill.id,
      billNumber: bill.billNumber,
      amount: toDisplay(bill.amount),
      issueDate: bill.issueDate.toISOString(),
      fileUrl: bill.fileUrl,
      fileName: bill.fileName,
      vendor: bill.vendor,
    })),
    receipts: receiptRows.map((receipt) => ({
      ...receipt,
      createdAt: receipt.createdAt.toISOString(),
    })),
    receiptCount,
  }
}
