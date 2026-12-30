/**
 * Saved accountant handoffs (H2b SDD §§3–5): owner preview/save/list/download
 * over immutable `FinanceExportSnapshot` rows. The sanitized payload stored
 * at save time is exactly the dataset the workbook is built from; downloads
 * return the stored bytes after a hash check and never rebuild.
 *
 * Transaction note: `buildFinanceExport` owns its own RepeatableRead
 * `$transaction` internally and accepts no client, so a save must not nest
 * one inside an outer transaction. Instead the builder transaction finishes
 * first (its dataset is then bound by `previewHash`), and only revision
 * allocation + insert run in a Serializable transaction — a single DB
 * boundary per phase, with allocation retried on serialization/unique
 * conflicts.
 */

import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { isSerializationConflict } from '@/lib/db-conflicts'
import {
  buildAccountantWorkbook, buildFinanceExport, previewFinanceExport,
  FINANCE_EXPORT_BUILDER_VERSION, XLSX_CONTENT_TYPE,
  type FinanceExportDataset, type FinanceExportScope,
} from '@/lib/mcp/finance-report'
import { canonicalJson } from '@/lib/tax-close/snapshot'
import {
  computeExportPreviewHash, computeExportScopeFingerprint, sha256Hex, NON_STATEMENT_WARNING,
} from './hash'

export { NON_STATEMENT_WARNING, computeExportPreviewHash, computeExportScopeFingerprint, XLSX_CONTENT_TYPE }

export class FinanceExportSnapshotError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'FinanceExportSnapshotError'
  }
}

/** Backstop byte caps (SDD §3): refuse to persist over these, never truncate. */
export const MAX_WORKBOOK_BYTES = 25 * 1024 * 1024
export const MAX_PAYLOAD_BYTES = 50 * 1024 * 1024
export const MAX_HANDOFF_LABEL_LENGTH = 120

export type ExportEvidenceIndexEntry = {
  lineId: string
  transactionId: string
  splitId: string | null
  receiptCount: number | null
}

/** Sanitized stored payload (SDD §3) — never owner-only or live-only fields. */
export type FinanceExportSnapshotPayload = {
  kind: 'finance-export-snapshot'
  builderVersion: string
  scope: FinanceExportScope
  scopeFingerprint: string
  generatedAt: string
  rowCount: number
  rows: FinanceExportDataset['rows']
  currencies: FinanceExportDataset['currencies']
  categoryTotals: FinanceExportDataset['categoryTotals']
  pivots: FinanceExportDataset['pivots']
  coverage: FinanceExportDataset['coverage']
  warnings: string[]
  exceptions: FinanceExportDataset['exceptions']
  evidenceIndex: ExportEvidenceIndexEntry[]
}

/**
 * Build the sanitized payload from one dataset. `evidenceIndex` is derived
 * only from `dataset.rows`; partial-split parent fields stay `null` exactly
 * as the builder emitted them. `unresolvedByCurrency`, `downloadPath` and
 * `appUrl` are stripped by construction (never copied).
 */
export function buildSanitizedSnapshotPayload(
  dataset: FinanceExportDataset,
  scopeFingerprint?: string,
): FinanceExportSnapshotPayload {
  const warnings = dataset.warnings.includes(NON_STATEMENT_WARNING)
    ? [...dataset.warnings]
    : [...dataset.warnings, NON_STATEMENT_WARNING]
  return {
    kind: 'finance-export-snapshot',
    builderVersion: dataset.builderVersion ?? FINANCE_EXPORT_BUILDER_VERSION,
    scope: dataset.scope,
    scopeFingerprint: scopeFingerprint ?? computeExportScopeFingerprint(dataset.scope),
    generatedAt: dataset.generatedAt,
    rowCount: dataset.rowCount,
    rows: dataset.rows,
    currencies: dataset.currencies,
    categoryTotals: dataset.categoryTotals,
    pivots: dataset.pivots,
    coverage: dataset.coverage,
    warnings,
    exceptions: dataset.exceptions,
    evidenceIndex: dataset.rows.map(row => ({
      lineId: row.lineId,
      transactionId: row.id,
      splitId: row.splitId,
      receiptCount: row.receiptCount,
    })),
  }
}

/** `<dateFrom> → <dateTo> · v<n>` — derived, never stored or hashed. */
export function buildAutoLabel(scope: Pick<FinanceExportScope, 'dateFrom' | 'dateTo'>, revision: number): string {
  return `${scope.dateFrom} → ${scope.dateTo} · v${revision}`
}

/** Download filename for a saved revision. */
export function buildDownloadFilename(
  scope: Pick<FinanceExportScope, 'dateFrom' | 'dateTo'>,
  revision: number,
): string {
  return `backoffice-accountant-${scope.dateFrom}-to-${scope.dateTo}-v${revision}.xlsx`
}

/** Trim a free-text label; empty → `null`; over 120 chars → 400. */
export function normalizeHandoffLabel(label?: string | null): string | null {
  if (label === undefined || label === null) return null
  if (typeof label !== 'string') throw new FinanceExportSnapshotError('Label must be text.', 400)
  const trimmed = label.trim()
  if (trimmed.length > MAX_HANDOFF_LABEL_LENGTH) {
    throw new FinanceExportSnapshotError(`Label must be at most ${MAX_HANDOFF_LABEL_LENGTH} characters.`, 400)
  }
  return trimmed.length > 0 ? trimmed : null
}

/** Refuse oversize artifacts with 413 before insert; never truncate. */
export function assertExportSizeLimits(
  payloadBytes: number,
  workbookBytes: number,
  limits: { maxPayloadBytes?: number; maxWorkbookBytes?: number } = {},
): void {
  const maxPayload = limits.maxPayloadBytes ?? MAX_PAYLOAD_BYTES
  const maxWorkbook = limits.maxWorkbookBytes ?? MAX_WORKBOOK_BYTES
  if (payloadBytes > maxPayload) {
    throw new FinanceExportSnapshotError('Export payload is too large to save. Choose a shorter period or fewer accounts.', 413)
  }
  if (workbookBytes > maxWorkbook) {
    throw new FinanceExportSnapshotError('Export workbook is too large to save. Choose a shorter period or fewer accounts.', 413)
  }
}

type SnapshotSummaryRow = {
  id: string
  scopeFingerprint: string
  revision: number
  label: string | null
  builderVersion: string
  scope: unknown
  previewHash: string
  workbookHash: string
  workbookSizeBytes: number
  rowCount: number
  createdAt: Date | string
}

/** Metadata only — never `payload` or workbook bytes. */
export type AccountantHandoffSummary = {
  id: string
  revision: number
  versionLabel: string
  autoLabel: string
  label: string | null
  scope: FinanceExportScope
  scopeFingerprint: string
  rowCount: number
  builderVersion: string
  workbookHash: string
  workbookSizeBytes: number
  previewHash: string
  createdAt: string
}

function toSummary(row: SnapshotSummaryRow): AccountantHandoffSummary {
  const scope = row.scope as FinanceExportScope
  return {
    id: row.id,
    revision: row.revision,
    versionLabel: `v${row.revision}`,
    autoLabel: buildAutoLabel(scope, row.revision),
    label: row.label,
    scope,
    scopeFingerprint: row.scopeFingerprint,
    rowCount: row.rowCount,
    builderVersion: row.builderVersion,
    workbookHash: row.workbookHash,
    workbookSizeBytes: row.workbookSizeBytes,
    previewHash: row.previewHash,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : new Date(row.createdAt).toISOString(),
  }
}

async function nextRevisionFor(userId: string, scopeFingerprint: string): Promise<number> {
  const latest = await prisma.financeExportSnapshot.findFirst({
    where: { userId, scopeFingerprint },
    orderBy: { revision: 'desc' },
    select: { revision: true },
  })
  return (latest?.revision ?? 0) + 1
}

export type AccountantHandoffPreview = ReturnType<typeof previewFinanceExport> & {
  builderVersion: string
  scopeFingerprint: string
  previewHash: string
  nextRevision: number
  nonStatementWarning: string
}

/**
 * Build the dataset once (no write) and return the owner preview projection
 * plus `unresolvedByCurrency` (owner-only, from the builder), the pinned
 * `builderVersion`, `scopeFingerprint`, `previewHash`, `nextRevision` and
 * the non-statement warning that the saved workbook will carry.
 */
export async function previewAccountantHandoff(userId: string, rawScope: unknown): Promise<AccountantHandoffPreview> {
  const dataset = await buildFinanceExport(userId, rawScope)
  const scopeFingerprint = computeExportScopeFingerprint(dataset.scope)
  const payload = buildSanitizedSnapshotPayload(dataset, scopeFingerprint)
  const previewHash = computeExportPreviewHash(payload)
  const sanitizedDataset: FinanceExportDataset = {
    ...dataset,
    builderVersion: payload.builderVersion,
    warnings: payload.warnings,
  }
  return {
    ...previewFinanceExport(sanitizedDataset),
    builderVersion: payload.builderVersion,
    scopeFingerprint,
    previewHash,
    nextRevision: await nextRevisionFor(userId, scopeFingerprint),
    nonStatementWarning: NON_STATEMENT_WARNING,
  }
}

export type SaveAccountantHandoffInput = {
  scope: unknown
  expectedPreviewHash: string
  label?: string | null
  /** Byte-cap overrides; default to the exported backstop caps. */
  maxPayloadBytes?: number
  maxWorkbookBytes?: number
}

function prismaErrorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' ? (error as { code?: string }).code : undefined
}

/**
 * Hash-bound save: rebuild the dataset, recompute `previewHash` and refuse
 * with 409 on mismatch (no write); otherwise build the workbook from the
 * sanitized dataset, enforce byte caps (413, no write), then allocate
 * `revision = max + 1` per `(userId, scopeFingerprint)` and insert inside a
 * Serializable transaction (retried on allocation conflicts). The label is
 * trimmed (≤120 chars, empty → `null`) and stored outside the hash.
 */
export async function saveAccountantHandoff(
  userId: string,
  input: SaveAccountantHandoffInput,
): Promise<AccountantHandoffSummary> {
  const label = normalizeHandoffLabel(input.label)
  const dataset = await buildFinanceExport(userId, input.scope)
  const scopeFingerprint = computeExportScopeFingerprint(dataset.scope)
  const payload = buildSanitizedSnapshotPayload(dataset, scopeFingerprint)
  const previewHash = computeExportPreviewHash(payload)
  if (previewHash !== input.expectedPreviewHash) {
    throw new FinanceExportSnapshotError('Books changed since preview — refresh and try again.', 409)
  }

  const limits = { maxPayloadBytes: input.maxPayloadBytes, maxWorkbookBytes: input.maxWorkbookBytes }
  const payloadBytes = Buffer.byteLength(canonicalJson(payload), 'utf8')
  assertExportSizeLimits(payloadBytes, 0, limits)

  const workbook = buildAccountantWorkbook({
    ...dataset,
    builderVersion: payload.builderVersion,
    warnings: payload.warnings,
  })
  assertExportSizeLimits(payloadBytes, workbook.byteLength, limits)
  const workbookHash = sha256Hex(workbook)

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(async tx => {
        const latest = await tx.financeExportSnapshot.findFirst({
          where: { userId, scopeFingerprint },
          orderBy: { revision: 'desc' },
          select: { revision: true },
        })
        const created = await tx.financeExportSnapshot.create({
          data: {
            userId,
            scopeFingerprint,
            revision: (latest?.revision ?? 0) + 1,
            label,
            builderVersion: payload.builderVersion,
            scope: dataset.scope as unknown as Prisma.InputJsonValue,
            previewHash,
            workbookHash,
            // Prisma's Bytes input wants an ArrayBuffer-backed Uint8Array.
            workbook: workbook as unknown as Uint8Array<ArrayBuffer>,
            workbookSizeBytes: workbook.byteLength,
            payload: payload as unknown as Prisma.InputJsonValue,
            rowCount: dataset.rowCount,
          },
        })
        return toSummary(created)
      }, { isolationLevel: 'Serializable', timeout: 15_000 })
    } catch (error) {
      if (error instanceof FinanceExportSnapshotError) throw error
      const conflict = prismaErrorCode(error) === 'P2002' || isSerializationConflict(error)
      if (!conflict) throw error
      if (attempt === 2) {
        throw new FinanceExportSnapshotError('This export was saved concurrently. Refresh the preview and try again.', 409)
      }
    }
  }
  throw new FinanceExportSnapshotError('This export was saved concurrently. Refresh the preview and try again.', 409)
}

/** Owner-scoped metadata list, newest first; never selects payload/workbook. */
export async function listAccountantHandoffs(userId: string): Promise<AccountantHandoffSummary[]> {
  const rows = await prisma.financeExportSnapshot.findMany({
    where: { userId },
    take: 200,
    orderBy: [{ createdAt: 'desc' }, { revision: 'desc' }],
    select: {
      id: true,
      scopeFingerprint: true,
      revision: true,
      label: true,
      builderVersion: true,
      scope: true,
      previewHash: true,
      workbookHash: true,
      workbookSizeBytes: true,
      rowCount: true,
      createdAt: true,
    },
  })
  return rows.map(toSummary)
}

export type AccountantHandoffDownload = {
  bytes: Buffer
  filename: string
  workbookHash: string
  revision: number
  contentType: typeof XLSX_CONTENT_TYPE
}

/**
 * Owner-scoped download of the exact stored bytes (404 foreign/missing).
 * Verifies `sha256(workbook) === workbookHash` and fails closed with 500 on
 * mismatch — never rebuilds.
 */
export async function getAccountantHandoffDownload(
  userId: string,
  id: string,
): Promise<AccountantHandoffDownload> {
  const row = await prisma.financeExportSnapshot.findFirst({
    where: { id, userId },
    select: { id: true, scope: true, revision: true, workbook: true, workbookHash: true },
  })
  if (!row) throw new FinanceExportSnapshotError('Record not found.', 404)
  const bytes = Buffer.isBuffer(row.workbook) ? row.workbook : Buffer.from(row.workbook)
  if (sha256Hex(bytes) !== row.workbookHash) {
    throw new FinanceExportSnapshotError('Stored workbook failed its integrity check.', 500)
  }
  const scope = row.scope as unknown as FinanceExportScope
  return {
    bytes,
    filename: buildDownloadFilename(scope, row.revision),
    workbookHash: row.workbookHash,
    revision: row.revision,
    contentType: XLSX_CONTENT_TYPE,
  }
}
