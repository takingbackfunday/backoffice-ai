/**
 * Fixed-asset register service (R2): owner-scoped CRUD, attended promotion of
 * ledger lines into assets, monthly depreciation posting, disposal, and
 * legacy `BalanceItem` conversion. Pure MACRS math lives in `./depreciation`;
 * this module is the Prisma boundary (integer cents in/out, `Decimal` strings
 * at the DB edge) and mirrors the period-lock guard: service-layer
 * `assertDatesUnlocked` checks first, Postgres triggers as backstop.
 *
 * Promotion, posting, disposal and conversion are app-only (attended routes
 * in the follow-up slice); MCP exposes read/preview and owner-stated creation
 * only. Disposal records proceeds on the asset — mapping proceeds cash rows
 * to `StatementRole.ASSET_SALE_PROCEEDS` is the statements layer's job, and
 * no synthetic transaction is invented here.
 */

import type { FixedAsset, Prisma, PrismaClient } from '@/generated/prisma/client'
import { isSerializationConflict } from '@/lib/db-conflicts'
import { ledgerLineId } from '@/lib/ledger/ledger-lines'
import { ownedProjectIdSet } from '@/lib/owned-projects'
import { assertDatesUnlocked } from '@/lib/period-locks/guard'
import { centsFromDecimal, centsToString, type Cents } from '@/lib/tax-close/types'
import {
  FixedAssetError,
  buildRecommendedSchedule,
  checkMidQuarterConvention,
  computeDepreciableBasis,
  computeDisposalGainLoss,
  spreadAnnualDepreciation,
  type DepreciationInput,
  type DisposalComputation,
  type MidQuarterResult,
  type RecommendedDepreciationSchedule,
} from './depreciation'
import {
  FIXED_ASSET_CLASSES,
  type DepreciationConvention,
  type DepreciationMethod,
  type FixedAssetClass,
} from './macrs-tables'

export class FixedAssetServiceError extends Error {
  constructor(message: string, readonly status = 400, readonly code?: string) {
    super(message)
    this.name = 'FixedAssetServiceError'
  }
}

const notFound = () => new FixedAssetServiceError('Record not found.', 404)

export type ProvenanceInput = 'APP' | 'OWNER_STATED'

export type FixedAssetInput = {
  name: string
  workspaceId?: string | null
  assetClass: FixedAssetClass
  method?: DepreciationMethod
  convention?: DepreciationConvention
  recoveryMonths?: number | null
  currency?: string
  /** YYYY-MM-DD */
  placedInServiceDate: string
  costBasisCents: Cents
  section179Cents?: Cents
  bonusPct?: number
  electionSource?: 'FORM_4562' | 'PREPARER' | null
  priorAccumulatedDepreciationCents?: Cents
  /** YYYY-MM-DD */
  priorAsOfDate?: string | null
  evidence?: string | null
  provenance?: ProvenanceInput
}

export type FixedAssetChanges = Partial<Omit<FixedAssetInput, 'provenance'>> & {
  disposedDate?: string | null
  saleProceedsCents?: Cents | null
}

export type FixedAssetRecord = {
  id: string
  workspaceId: string | null
  name: string
  assetClass: FixedAssetClass
  method: DepreciationMethod
  convention: DepreciationConvention
  recoveryMonths: number | null
  currency: string
  placedInServiceDate: string
  costBasisCents: Cents
  section179Cents: Cents
  bonusPct: number
  electionSource: string | null
  priorAccumulatedDepreciationCents: Cents
  priorAsOfDate: string | null
  disposedDate: string | null
  saleProceedsCents: Cents | null
  provenance: string
  evidence: string | null
  createdAt: string
  updatedAt: string
}

export type PromoteLineInput = { transactionId: string; splitId?: string | null }

export type PromoteLinesInput = {
  lines: PromoteLineInput[]
  capitalPurchaseCategoryId: string
  asset: {
    name: string
    assetClass: FixedAssetClass
    method?: DepreciationMethod
    convention?: DepreciationConvention
    recoveryMonths?: number | null
    currency?: string
    /** YYYY-MM-DD; defaults to the earliest source line. */
    placedInServiceDate?: string | null
    /** Defaults to Σ source magnitudes; when supplied it must equal that sum. */
    costBasisCents?: Cents
    section179Cents?: Cents
    bonusPct?: number
    electionSource?: 'FORM_4562' | 'PREPARER' | null
    /** Defaults to the lines' unanimous workspace, else null. */
    workspaceId?: string | null
    evidence?: string | null
  }
  expectedSplitRevisions?: Record<string, number>
}

export type PostDepreciationInput = {
  year: number
  /** Default RECOMMENDED. PREPARER requires `annualAmountCents`. */
  basis?: 'RECOMMENDED' | 'PREPARER'
  annualAmountCents?: Cents
}

export type DisposeInput = {
  /** YYYY-MM-DD */
  disposedDate: string
  saleProceedsCents: Cents
  /**
   * Optional preparer-entered final partial-period amount for the disposal
   * year, spread over the active months and posted (basis PREPARER) before
   * gain/loss is computed. Omit to dispose on postings to date.
   */
  finalDepreciationCents?: Cents
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const isoDay = (date: Date): string => date.toISOString().slice(0, 10)
const utcDay = (day: string): Date => new Date(`${day}T00:00:00Z`)

function assertDay(value: string, label: string): string {
  if (!DATE_RE.test(value)) throw new FixedAssetServiceError(`${label} must be a YYYY-MM-DD date.`, 400)
  const parsed = new Date(`${value}T00:00:00Z`)
  if (!Number.isFinite(parsed.getTime()) || isoDay(parsed) !== value) {
    throw new FixedAssetServiceError(`${label} is not a valid date: ${value}`, 400)
  }
  return value
}

function assertCentsValue(value: number, label: string): Cents {
  if (!Number.isSafeInteger(value)) throw new FixedAssetServiceError(`${label} must be integer cents.`, 400)
  return value
}

function assertEvidence(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null
  const trimmed = text.trim()
  if (!trimmed) return null
  if (trimmed.length > 500) throw new FixedAssetServiceError('Evidence notes are capped at 500 characters.', 400)
  if (/\d{9,}/.test(trimmed)) throw new FixedAssetServiceError('Evidence notes must not contain account numbers.', 400)
  return trimmed
}

function assertName(name: string): string {
  const trimmed = name?.trim()
  if (!trimmed || trimmed.length > 200) throw new FixedAssetServiceError('Asset name is required (max 200 characters).', 400)
  return trimmed
}

function assertCurrency(value: string | undefined): string {
  const currency = (value?.trim().toUpperCase() || 'USD')
  if (!/^[A-Z]{3}$/.test(currency)) throw new FixedAssetServiceError('Currency must be a three-letter code.', 400)
  return currency
}

function assertElectionSource(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  if (value !== 'FORM_4562' && value !== 'PREPARER') {
    throw new FixedAssetServiceError("Election source must be 'FORM_4562' or 'PREPARER'.", 400)
  }
  return value
}

function monthEndDate(month: string): Date {
  const [year, mon] = month.split('-').map(Number)
  return new Date(Date.UTC(year, mon, 0))
}

function mapEngineError(error: unknown): never {
  if (error instanceof FixedAssetError) throw new FixedAssetServiceError(error.message, error.status)
  throw error
}

function errorCode(error: unknown): string | null {
  return error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : null
}

/** Engine input for one stored asset row (re-validates config fail-closed). */
export function depreciationInputFromAsset(row: FixedAsset): DepreciationInput {
  return {
    assetClass: row.assetClass as FixedAssetClass,
    placedInServiceDate: isoDay(row.placedInServiceDate),
    costBasisCents: centsFromDecimal(row.costBasis),
    section179Cents: centsFromDecimal(row.section179),
    bonusPct: row.bonusPct,
    method: row.method as DepreciationMethod,
    convention: row.convention as DepreciationConvention,
    recoveryMonths: row.recoveryMonths,
    priorAccumulatedDepreciationCents: centsFromDecimal(row.priorAccumulatedDepreciation),
    disposedDate: row.disposedDate ? isoDay(row.disposedDate) : null,
  }
}

export function serializeFixedAsset(row: FixedAsset, ownedProjectIds: ReadonlySet<string>): FixedAssetRecord {
  return {
    id: row.id,
    workspaceId: row.projectId !== null && ownedProjectIds.has(row.projectId) ? row.projectId : null,
    name: row.name,
    assetClass: row.assetClass as FixedAssetClass,
    method: row.method as DepreciationMethod,
    convention: row.convention as DepreciationConvention,
    recoveryMonths: row.recoveryMonths,
    currency: row.currency,
    placedInServiceDate: isoDay(row.placedInServiceDate),
    costBasisCents: centsFromDecimal(row.costBasis),
    section179Cents: centsFromDecimal(row.section179),
    bonusPct: row.bonusPct,
    electionSource: row.electionSource,
    priorAccumulatedDepreciationCents: centsFromDecimal(row.priorAccumulatedDepreciation),
    priorAsOfDate: row.priorAsOfDate ? isoDay(row.priorAsOfDate) : null,
    disposedDate: row.disposedDate ? isoDay(row.disposedDate) : null,
    saleProceedsCents: row.saleProceeds === null ? null : centsFromDecimal(row.saleProceeds),
    provenance: row.provenance,
    evidence: row.evidence,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

type Db = Pick<PrismaClient, '$transaction'>
type Tx = Prisma.TransactionClient

export function createFixedAssetService(db: Db) {
  async function writeSerializable<T>(operation: (tx: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await db.$transaction(operation, { isolationLevel: 'Serializable' })
      } catch (error) {
        if (attempt < 2 && isSerializationConflict(error)) continue
        throw error
      }
    }
  }

  async function requireOwnedProject(tx: Tx, userId: string, projectId: string | null | undefined) {
    if (projectId === null || projectId === undefined) return
    const project = await tx.project.findFirst({ where: { id: projectId, userId }, select: { id: true } })
    if (!project) throw notFound()
  }

  async function requireAsset(tx: Tx, userId: string, assetId: string): Promise<FixedAsset> {
    const asset = await tx.fixedAsset.findFirst({ where: { id: assetId, userId } })
    if (!asset) throw notFound()
    return asset
  }

  /** Validate merged config through the pure engine; returns resolved method/convention/recovery. */
  function resolveConfig(input: DepreciationInput): RecommendedDepreciationSchedule {
    try {
      return buildRecommendedSchedule(input)
    } catch (error) {
      return mapEngineError(error)
    }
  }

  function validateInput(input: FixedAssetInput) {
    if (!(FIXED_ASSET_CLASSES as readonly string[]).includes(input.assetClass)) {
      throw new FixedAssetServiceError(`Unknown fixed asset class: ${String(input.assetClass)}`, 400)
    }
    assertDay(input.placedInServiceDate, 'placedInServiceDate')
    if (input.priorAsOfDate) assertDay(input.priorAsOfDate, 'priorAsOfDate')
    const costBasisCents = assertCentsValue(input.costBasisCents, 'costBasisCents')
    if (costBasisCents <= 0) throw new FixedAssetServiceError('Cost basis must be positive.', 400)
    const section179Cents = assertCentsValue(input.section179Cents ?? 0, 'section179Cents')
    if (section179Cents < 0) throw new FixedAssetServiceError('Section 179 amount must not be negative.', 400)
    const prior = assertCentsValue(input.priorAccumulatedDepreciationCents ?? 0, 'priorAccumulatedDepreciationCents')
    if (prior < 0) throw new FixedAssetServiceError('Prior accumulated depreciation must not be negative.', 400)
    if (input.bonusPct !== undefined && (!Number.isSafeInteger(input.bonusPct) || input.bonusPct < 0 || input.bonusPct > 100)) {
      throw new FixedAssetServiceError('Bonus percentage must be an integer 0-100.', 400)
    }
    if (input.provenance !== undefined && input.provenance !== 'APP' && input.provenance !== 'OWNER_STATED') {
      throw new FixedAssetServiceError("Provenance must be 'APP' or 'OWNER_STATED'.", 400)
    }
    return { costBasisCents, section179Cents, prior }
  }

  async function listFixedAssets(userId: string, projectId?: string | null) {
    return db.$transaction(async tx => {
      const rows = await tx.fixedAsset.findMany({
        where: {
          userId,
          ...(projectId !== undefined
            ? { projectId, ...(projectId ? { project: { userId } } : {}) }
            : {}),
        },
        include: { _count: { select: { depreciationEntries: true } } },
        orderBy: [{ placedInServiceDate: 'asc' }, { id: 'asc' }],
      })
      const ownedProjectIds = await ownedProjectIdSet(tx, userId, rows.map(row => row.projectId))
      return rows.map(row => ({ ...serializeFixedAsset(row, ownedProjectIds), depreciationEntryCount: row._count.depreciationEntries }))
    })
  }

  async function getFixedAsset(userId: string, assetId: string) {
    return db.$transaction(async tx => {
      const asset = await tx.fixedAsset.findFirst({
        where: { id: assetId, userId },
        include: {
          sources: { orderBy: { createdAt: 'asc' } },
          depreciationEntries: { orderBy: [{ month: 'asc' }, { id: 'asc' }] },
        },
      })
      if (!asset) throw notFound()
      const { sources, depreciationEntries, ...row } = asset
      const ownedProjectIds = await ownedProjectIdSet(tx, userId, [row.projectId])
      return {
        ...serializeFixedAsset(row as FixedAsset, ownedProjectIds),
        sources: sources.map(source => ({
          id: source.id,
          lineKey: source.lineKey,
          transactionId: source.transactionId,
          splitId: source.splitId,
          amountCents: centsFromDecimal(source.amount),
        })),
        depreciationEntries: depreciationEntries.map(entry => ({
          id: entry.id,
          month: entry.month,
          amountCents: centsFromDecimal(entry.amount),
          basis: entry.basis,
          postedAt: entry.postedAt.toISOString(),
        })),
      }
    })
  }

  async function createFixedAsset(userId: string, input: FixedAssetInput): Promise<FixedAssetRecord> {
    const name = assertName(input.name)
    const { costBasisCents, section179Cents, prior } = validateInput(input)
    const schedule = resolveConfig({
      assetClass: input.assetClass,
      placedInServiceDate: input.placedInServiceDate,
      costBasisCents,
      section179Cents,
      bonusPct: input.bonusPct ?? 0,
      method: input.method,
      convention: input.convention,
      recoveryMonths: input.recoveryMonths,
      priorAccumulatedDepreciationCents: prior,
      disposedDate: null,
    })
    const currency = assertCurrency(input.currency)
    const electionSource = assertElectionSource(input.electionSource)
    const evidence = assertEvidence(input.evidence)
    return db.$transaction(async tx => {
      await requireOwnedProject(tx, userId, input.workspaceId ?? null)
      await assertDatesUnlocked(tx, userId, [utcDay(input.placedInServiceDate)])
      const row = await tx.fixedAsset.create({
        data: {
          userId,
          projectId: input.workspaceId ?? null,
          name,
          assetClass: schedule.assetClass,
          method: schedule.method,
          convention: schedule.convention,
          recoveryMonths: schedule.recoveryMonths,
          currency,
          placedInServiceDate: utcDay(input.placedInServiceDate),
          costBasis: centsToString(costBasisCents),
          bonusPct: input.bonusPct ?? 0,
          section179: centsToString(section179Cents),
          electionSource,
          priorAccumulatedDepreciation: centsToString(prior),
          priorAsOfDate: input.priorAsOfDate ? utcDay(input.priorAsOfDate) : null,
          provenance: input.provenance ?? 'APP',
          evidence,
        },
      })
      return serializeFixedAsset(row, await ownedProjectIdSet(tx, userId, [row.projectId]))
    })
  }

  async function updateFixedAsset(userId: string, assetId: string, changes: FixedAssetChanges): Promise<FixedAssetRecord> {
    return db.$transaction(async tx => {
      const existing = await requireAsset(tx, userId, assetId)
      const keys = Object.keys(changes).filter(key => changes[key as keyof FixedAssetChanges] !== undefined)
      const metadataOnly = keys.length > 0 && keys.every(key => key === 'name' || key === 'evidence')
      const financialKeys = ['costBasisCents', 'section179Cents', 'bonusPct', 'priorAccumulatedDepreciationCents',
        'placedInServiceDate', 'assetClass', 'method', 'convention', 'recoveryMonths'] as const
      if (!metadataOnly && financialKeys.some(key => keys.includes(key))) {
        const posted = await tx.depreciationEntry.findFirst({ where: { fixedAssetId: assetId }, select: { id: true } })
        if (posted) {
          throw new FixedAssetServiceError(
            'This asset already has posted depreciation entries. Basis and schedule changes are refused; reverse the postings first.',
            409, 'FIXED_ASSET_HAS_ENTRIES')
        }
      }
      if (changes.workspaceId !== undefined) await requireOwnedProject(tx, userId, changes.workspaceId)

      // A class change re-derives method/convention/recovery from the new
      // class defaults unless the caller supplies them explicitly — carrying
      // the old class's config (e.g. LAND's NONE) into the new class would
      // silently store a degenerate schedule. OTHER then fails closed in
      // the engine unless recoveryMonths is supplied with the change.
      const classChanged = changes.assetClass !== undefined && changes.assetClass !== existing.assetClass
      const merged: FixedAssetInput = {
        name: changes.name ?? existing.name,
        workspaceId: changes.workspaceId !== undefined ? changes.workspaceId : existing.projectId,
        assetClass: (changes.assetClass ?? existing.assetClass) as FixedAssetClass,
        method: changes.method !== undefined ? changes.method : classChanged ? undefined : (existing.method as DepreciationMethod),
        convention: changes.convention !== undefined ? changes.convention : classChanged ? undefined : (existing.convention as DepreciationConvention),
        recoveryMonths: changes.recoveryMonths !== undefined ? changes.recoveryMonths : classChanged ? undefined : existing.recoveryMonths,
        currency: changes.currency ?? existing.currency,
        placedInServiceDate: changes.placedInServiceDate ?? isoDay(existing.placedInServiceDate),
        costBasisCents: changes.costBasisCents ?? centsFromDecimal(existing.costBasis),
        section179Cents: changes.section179Cents ?? centsFromDecimal(existing.section179),
        bonusPct: changes.bonusPct ?? existing.bonusPct,
        electionSource: changes.electionSource !== undefined ? changes.electionSource : (existing.electionSource as FixedAssetInput['electionSource']),
        priorAccumulatedDepreciationCents:
          changes.priorAccumulatedDepreciationCents ?? centsFromDecimal(existing.priorAccumulatedDepreciation),
        priorAsOfDate: changes.priorAsOfDate !== undefined ? changes.priorAsOfDate : (existing.priorAsOfDate ? isoDay(existing.priorAsOfDate) : null),
        evidence: changes.evidence !== undefined ? assertEvidence(changes.evidence) : existing.evidence,
      }
      const { costBasisCents, section179Cents, prior } = validateInput(merged)
      const disposedDate = changes.disposedDate !== undefined
        ? (changes.disposedDate === null ? null : assertDay(changes.disposedDate, 'disposedDate'))
        : (existing.disposedDate ? isoDay(existing.disposedDate) : null)
      if (disposedDate && disposedDate < merged.placedInServiceDate) {
        throw new FixedAssetServiceError('Disposal date is before the placed-in-service date.', 400)
      }
      const schedule = resolveConfig({
        assetClass: merged.assetClass,
        placedInServiceDate: merged.placedInServiceDate,
        costBasisCents,
        section179Cents,
        bonusPct: merged.bonusPct ?? 0,
        method: merged.method,
        convention: merged.convention,
        recoveryMonths: merged.recoveryMonths,
        priorAccumulatedDepreciationCents: prior,
        disposedDate,
      })
      if (changes.saleProceedsCents !== undefined && changes.saleProceedsCents !== null) {
        const proceeds = assertCentsValue(changes.saleProceedsCents, 'saleProceedsCents')
        if (proceeds < 0) throw new FixedAssetServiceError('Sale proceeds must not be negative.', 400)
      }

      if (!metadataOnly) {
        const lockDates = [existing.placedInServiceDate]
        if (merged.placedInServiceDate !== isoDay(existing.placedInServiceDate)) lockDates.push(utcDay(merged.placedInServiceDate))
        if (existing.disposedDate) lockDates.push(existing.disposedDate)
        if (disposedDate && disposedDate !== (existing.disposedDate ? isoDay(existing.disposedDate) : null)) lockDates.push(utcDay(disposedDate))
        await assertDatesUnlocked(tx, userId, lockDates)
      }

      const data: Prisma.FixedAssetUncheckedUpdateInput = {}
      if (changes.name !== undefined) data.name = assertName(changes.name)
      if (changes.workspaceId !== undefined) data.projectId = changes.workspaceId
      if (changes.assetClass !== undefined) data.assetClass = schedule.assetClass
      if (changes.method !== undefined || changes.convention !== undefined || changes.recoveryMonths !== undefined ||
        changes.assetClass !== undefined) {
        data.method = schedule.method
        data.convention = schedule.convention
        data.recoveryMonths = schedule.recoveryMonths
      }
      if (changes.currency !== undefined) data.currency = assertCurrency(changes.currency)
      if (changes.placedInServiceDate !== undefined) data.placedInServiceDate = utcDay(merged.placedInServiceDate)
      if (changes.costBasisCents !== undefined) data.costBasis = centsToString(costBasisCents)
      if (changes.section179Cents !== undefined) data.section179 = centsToString(section179Cents)
      if (changes.bonusPct !== undefined) data.bonusPct = merged.bonusPct ?? 0
      if (changes.electionSource !== undefined) data.electionSource = assertElectionSource(changes.electionSource)
      if (changes.priorAccumulatedDepreciationCents !== undefined) data.priorAccumulatedDepreciation = centsToString(prior)
      if (changes.priorAsOfDate !== undefined) data.priorAsOfDate = merged.priorAsOfDate ? utcDay(merged.priorAsOfDate) : null
      if (changes.evidence !== undefined) data.evidence = merged.evidence
      if (changes.disposedDate !== undefined) data.disposedDate = disposedDate ? utcDay(disposedDate) : null
      if (changes.saleProceedsCents !== undefined) {
        data.saleProceeds = changes.saleProceedsCents === null ? null : centsToString(changes.saleProceedsCents)
      }
      const row = await tx.fixedAsset.update({ where: { id: assetId }, data })
      return serializeFixedAsset(row, await ownedProjectIdSet(tx, userId, [row.projectId]))
    })
  }

  async function deleteFixedAsset(userId: string, assetId: string) {
    return db.$transaction(async tx => {
      const existing = await requireAsset(tx, userId, assetId)
      const lockDates = [existing.placedInServiceDate, ...(existing.disposedDate ? [existing.disposedDate] : [])]
      await assertDatesUnlocked(tx, userId, lockDates)
      await tx.fixedAsset.delete({ where: { id: assetId } })
      return { id: assetId, deleted: true as const }
    })
  }

  async function previewDepreciationSchedule(userId: string, assetId: string) {
    return db.$transaction(async tx => {
      const asset = await requireAsset(tx, userId, assetId)
      let schedule: RecommendedDepreciationSchedule
      try {
        schedule = buildRecommendedSchedule(depreciationInputFromAsset(asset))
      } catch (error) {
        return mapEngineError(error)
      }
      const taxYear = asset.placedInServiceDate.getUTCFullYear()
      const sameYear = await tx.fixedAsset.findMany({
        where: {
          userId,
          currency: asset.currency,
          placedInServiceDate: { gte: utcDay(`${taxYear}-01-01`), lt: utcDay(`${taxYear + 1}-01-01`) },
        },
        select: { assetClass: true, placedInServiceDate: true, costBasis: true, section179: true, bonusPct: true },
      })
      let midQuarter: MidQuarterResult
      try {
        midQuarter = checkMidQuarterConvention({
          taxYear,
          assets: sameYear.map(row => ({
            assetClass: row.assetClass as FixedAssetClass,
            placedInServiceDate: isoDay(row.placedInServiceDate),
            basisCents: computeDepreciableBasis(
              centsFromDecimal(row.costBasis), centsFromDecimal(row.section179), row.bonusPct).depreciableBasisCents,
          })),
        })
      } catch (error) {
        return mapEngineError(error)
      }
      return { asset: serializeFixedAsset(asset, await ownedProjectIdSet(tx, userId, [asset.projectId])), schedule, midQuarter }
    })
  }

  /**
   * Attended promotion: capitalize ledger lines into a new asset in one
   * Serializable transaction (period lock per source line, `lineKey`
   * uniqueness, split-revision CAS, atomic reclassification to the
   * CAPITAL_PURCHASE category). Matched movement legs are refused.
   */
  async function promoteLinesToFixedAsset(userId: string, input: PromoteLinesInput) {
    if (!input.lines?.length) throw new FixedAssetServiceError('Select at least one ledger line to promote.', 400)
    const assetName = assertName(input.asset.name)
    const lineKeys = input.lines.map(line => ledgerLineId(line.transactionId, line.splitId ?? null))
    if (new Set(lineKeys).size !== lineKeys.length) {
      throw new FixedAssetServiceError('The same ledger line was selected twice.', 400)
    }
    try {
      return await writeSerializable(async tx => {
        const category = await tx.category.findFirst({ where: { id: input.capitalPurchaseCategoryId, userId }, select: { id: true, statementRole: true } })
        if (!category) throw notFound()
        if (category.statementRole !== 'CAPITAL_PURCHASE') {
          throw new FixedAssetServiceError('Promotion requires a category with the CAPITAL_PURCHASE statement role.', 400)
        }
        const projectSupplied = Object.prototype.hasOwnProperty.call(input.asset, 'workspaceId')
        const explicitProjectId = projectSupplied ? (input.asset.workspaceId ?? null) : undefined
        if (explicitProjectId) await requireOwnedProject(tx, userId, explicitProjectId)

        const txIds = [...new Set(input.lines.map(line => line.transactionId))]
        const transactions = await tx.transaction.findMany({
          where: { id: { in: txIds }, account: { userId } },
          select: {
            id: true, date: true, amount: true, projectId: true, splitRevision: true,
            account: { select: { currency: true } },
            splits: { select: { id: true, amount: true, projectId: true } },
          },
        })
        const txById = new Map(transactions.map(row => [row.id, row]))
        if (txById.size !== txIds.length) throw notFound()

        const resolved = input.lines.map(line => {
          const record = txById.get(line.transactionId)!
          const lineKey = ledgerLineId(line.transactionId, line.splitId ?? null)
          if (line.splitId) {
            const split = record.splits.find(row => row.id === line.splitId)
            if (!split) throw notFound()
            return {
              lineKey, transactionId: line.transactionId, splitId: line.splitId,
              amountCents: centsFromDecimal(split.amount), date: isoDay(record.date),
              projectId: split.projectId, splitRevision: record.splitRevision,
              currency: record.account.currency,
            }
          }
          if (record.splits.length > 0) {
            throw new FixedAssetServiceError(
              'That transaction is split. Name the split line to promote instead of the whole transaction.', 400)
          }
          return {
            lineKey, transactionId: line.transactionId, splitId: null,
            amountCents: centsFromDecimal(record.amount), date: isoDay(record.date),
            projectId: record.projectId, splitRevision: record.splitRevision,
            currency: record.account.currency,
          }
        })
        for (const line of resolved) {
          if (line.amountCents >= 0) {
            throw new FixedAssetServiceError('Only outflow ledger lines can be promoted to a fixed asset.', 400)
          }
        }
        const currencies = [...new Set(resolved.map(line => line.currency))]
        if (currencies.length !== 1) {
          throw new FixedAssetServiceError('Promoted lines span multiple currencies; promote one currency at a time.', 400)
        }
        const currency = assertCurrency(input.asset.currency ?? currencies[0])
        if (currency !== currencies[0]) {
          throw new FixedAssetServiceError('Asset currency must match the promoted lines\u2019 currency.', 400)
        }

        const matched = await tx.movementMatch.findFirst({
          where: { OR: [{ fromTransactionId: { in: txIds } }, { toTransactionId: { in: txIds } }] },
          select: { id: true },
        })
        if (matched) {
          throw new FixedAssetServiceError('A matched movement leg cannot be promoted to a fixed asset.', 409, 'MATCHED_MOVEMENT')
        }

        for (const txId of txIds) {
          const expected = input.expectedSplitRevisions?.[txId]
          if (expected !== undefined && expected !== txById.get(txId)!.splitRevision) {
            throw new FixedAssetServiceError(
              'A source transaction changed since it was read. Reload it and try again.', 409, 'SPLIT_REVISION_CONFLICT')
          }
        }

        const placedInServiceDate = input.asset.placedInServiceDate
          ? assertDay(input.asset.placedInServiceDate, 'placedInServiceDate')
          : resolved.map(line => line.date).sort()[0]
        await assertDatesUnlocked(tx, userId, [
          ...resolved.map(line => utcDay(line.date)), utcDay(placedInServiceDate),
        ])

        const existingSources = await tx.fixedAssetSource.findMany({
          where: { lineKey: { in: lineKeys } }, select: { lineKey: true },
        })
        if (existingSources.length) {
          throw new FixedAssetServiceError(
            'One of the selected lines already funds a fixed asset and cannot be promoted twice.', 409, 'LINE_ALREADY_PROMOTED')
        }

        const totalCostCents = resolved.reduce((sum, line) => sum - line.amountCents, 0)
        if (input.asset.costBasisCents !== undefined && input.asset.costBasisCents !== totalCostCents) {
          throw new FixedAssetServiceError(
            `Cost basis must equal the promoted lines' total (${centsToString(totalCostCents)}); pass costBasisCents only to confirm it.`, 400)
        }
        const section179Cents = assertCentsValue(input.asset.section179Cents ?? 0, 'section179Cents')
        const schedule = resolveConfig({
          assetClass: input.asset.assetClass,
          placedInServiceDate,
          costBasisCents: totalCostCents,
          section179Cents,
          bonusPct: input.asset.bonusPct ?? 0,
          method: input.asset.method,
          convention: input.asset.convention,
          recoveryMonths: input.asset.recoveryMonths,
          priorAccumulatedDepreciationCents: 0,
          disposedDate: null,
        })
        const lineProjectIds = [...new Set(resolved.map(line => line.projectId))]
        // Inheritance is validated fail-closed: an explicit assignment (even
        // null) overrides the lines, but an omitted one may only inherit
        // owned projects. Mixed owned projects still fall through to null.
        if (!projectSupplied) {
          const ownedInherited = await ownedProjectIdSet(tx, userId, lineProjectIds)
          if (lineProjectIds.some(id => id !== null && !ownedInherited.has(id))) throw notFound()
        }
        const finalProjectId = projectSupplied
          ? explicitProjectId!
          : (lineProjectIds.length === 1 ? lineProjectIds[0] : null)

        const asset = await tx.fixedAsset.create({
          data: {
            userId,
            projectId: finalProjectId,
            name: assetName,
            assetClass: schedule.assetClass,
            method: schedule.method,
            convention: schedule.convention,
            recoveryMonths: schedule.recoveryMonths,
            currency,
            placedInServiceDate: utcDay(placedInServiceDate),
            costBasis: centsToString(totalCostCents),
            bonusPct: input.asset.bonusPct ?? 0,
            section179: centsToString(section179Cents),
            electionSource: assertElectionSource(input.asset.electionSource),
            priorAccumulatedDepreciation: '0.00',
            provenance: 'APP',
            evidence: assertEvidence(input.asset.evidence),
          },
        })
        await tx.fixedAssetSource.createMany({
          data: resolved.map(line => ({
            fixedAssetId: asset.id,
            userId,
            lineKey: line.lineKey,
            transactionId: line.transactionId,
            splitId: line.splitId,
            // Positive magnitude funded into cost.
            amount: centsToString(-line.amountCents),
          })),
        })

        const bumped = new Set<string>()
        for (const line of resolved) {
          if (line.splitId) {
            const updatedSplit = await tx.transactionSplit.updateMany({
              where: { id: line.splitId, transactionId: line.transactionId },
              data: { categoryId: category.id },
            })
            if (updatedSplit.count !== 1) {
              throw new FixedAssetServiceError('A split line changed while promoting. Reload and try again.', 409, 'SPLIT_REVISION_CONFLICT')
            }
          } else {
            const updatedTx = await tx.transaction.updateMany({
              where: { id: line.transactionId, splitRevision: line.splitRevision, account: { userId } },
              data: { categoryId: category.id, category: null, splitRevision: { increment: 1 } },
            })
            if (updatedTx.count !== 1) {
              throw new FixedAssetServiceError('A source transaction changed while promoting. Reload and try again.', 409, 'SPLIT_REVISION_CONFLICT')
            }
            bumped.add(line.transactionId)
          }
        }
        for (const line of resolved) {
          if (!line.splitId || bumped.has(line.transactionId)) continue
          const updatedTx = await tx.transaction.updateMany({
            where: { id: line.transactionId, splitRevision: line.splitRevision, account: { userId } },
            data: { splitRevision: { increment: 1 } },
          })
          if (updatedTx.count !== 1) {
            throw new FixedAssetServiceError('A source transaction changed while promoting. Reload and try again.', 409, 'SPLIT_REVISION_CONFLICT')
          }
          bumped.add(line.transactionId)
        }

        return {
          asset: serializeFixedAsset(asset, await ownedProjectIdSet(tx, userId, [finalProjectId])),
          sources: resolved.map(line => ({
            lineKey: line.lineKey,
            transactionId: line.transactionId,
            splitId: line.splitId,
            amountCents: -line.amountCents,
          })),
          totalCostCents,
        }
      })
    } catch (error) {
      if (errorCode(error) === 'P2002') {
        throw new FixedAssetServiceError(
          'One of the selected lines already funds a fixed asset and cannot be promoted twice.', 409, 'LINE_ALREADY_PROMOTED')
      }
      throw error
    }
  }

  async function postDepreciation(userId: string, assetId: string, input: PostDepreciationInput) {
    if (!Number.isSafeInteger(input.year) || input.year < 1900 || input.year > 2100) {
      throw new FixedAssetServiceError('Year must be a four-digit year.', 400)
    }
    const basis = input.basis ?? 'RECOMMENDED'
    return db.$transaction(async tx => {
      const asset = await requireAsset(tx, userId, assetId)
      const basisCalc = computeDepreciableBasis(
        centsFromDecimal(asset.costBasis), centsFromDecimal(asset.section179), asset.bonusPct)
      const entries = await tx.depreciationEntry.findMany({
        where: { fixedAssetId: assetId }, select: { month: true, amount: true },
      })
      const postedTotalCents = entries.reduce((sum, entry) => sum + centsFromDecimal(entry.amount), 0)
      const priorCents = centsFromDecimal(asset.priorAccumulatedDepreciation)

      let annualAmountCents: Cents
      if (basis === 'RECOMMENDED') {
        let schedule: RecommendedDepreciationSchedule
        try {
          schedule = buildRecommendedSchedule(depreciationInputFromAsset(asset))
        } catch (error) {
          return mapEngineError(error)
        }
        const row = schedule.rows.find(entry => entry.year === input.year)
        if (!row || row.amountCents <= 0) {
          throw new FixedAssetServiceError(`No recommended depreciation is scheduled for ${input.year}.`, 400)
        }
        annualAmountCents = row.amountCents
      } else {
        if (input.annualAmountCents === undefined) {
          throw new FixedAssetServiceError('A PREPARER posting needs annualAmountCents.', 400)
        }
        annualAmountCents = assertCentsValue(input.annualAmountCents, 'annualAmountCents')
        if (annualAmountCents <= 0) throw new FixedAssetServiceError('Annual depreciation must be positive.', 400)
      }
      if (priorCents + postedTotalCents + annualAmountCents > basisCalc.depreciableBasisCents) {
        throw new FixedAssetServiceError(
          'Posting this amount would exceed the depreciable basis (cost less §179 and bonus).', 400)
      }

      let rows: { month: string; amountCents: Cents }[]
      try {
        rows = spreadAnnualDepreciation({
          annualCents: annualAmountCents,
          year: input.year,
          placedInServiceDate: isoDay(asset.placedInServiceDate),
          disposedDate: asset.disposedDate ? isoDay(asset.disposedDate) : null,
        })
      } catch (error) {
        return mapEngineError(error)
      }
      const existingMonths = new Set(entries.map(entry => entry.month))
      if (rows.some(row => existingMonths.has(row.month))) {
        throw new FixedAssetServiceError(
          'Depreciation was already posted for part of this year. The unique (asset, month) posting prevents double-posting.', 409)
      }
      await assertDatesUnlocked(tx, userId, rows.map(row => monthEndDate(row.month)))
      try {
        await tx.depreciationEntry.createMany({
          data: rows.map(row => ({
            fixedAssetId: assetId,
            userId,
            month: row.month,
            amount: centsToString(row.amountCents),
            basis,
          })),
        })
      } catch (error) {
        if (errorCode(error) === 'P2002') {
          throw new FixedAssetServiceError('Depreciation was already posted for part of this year; nothing was written.', 409)
        }
        throw error
      }
      return {
        assetId,
        year: input.year,
        basis,
        annualAmountCents,
        entries: rows,
        postedTotalCents: postedTotalCents + annualAmountCents,
        depreciableBasisCents: basisCalc.depreciableBasisCents,
      }
    })
  }

  async function disposeFixedAsset(userId: string, assetId: string, input: DisposeInput) {
    assertDay(input.disposedDate, 'disposedDate')
    const saleProceedsCents = assertCentsValue(input.saleProceedsCents, 'saleProceedsCents')
    if (saleProceedsCents < 0) throw new FixedAssetServiceError('Sale proceeds must not be negative.', 400)
    if (input.finalDepreciationCents !== undefined) {
      const finalCents = assertCentsValue(input.finalDepreciationCents, 'finalDepreciationCents')
      if (finalCents < 0) throw new FixedAssetServiceError('Final depreciation must not be negative.', 400)
    }
    return db.$transaction(async tx => {
      const asset = await requireAsset(tx, userId, assetId)
      if (asset.disposedDate) {
        throw new FixedAssetServiceError('This asset has already been disposed.', 409, 'ALREADY_DISPOSED')
      }
      if (input.disposedDate < isoDay(asset.placedInServiceDate)) {
        throw new FixedAssetServiceError('Disposal date is before the placed-in-service date.', 400)
      }
      await assertDatesUnlocked(tx, userId, [asset.placedInServiceDate, utcDay(input.disposedDate)])

      const entries = await tx.depreciationEntry.findMany({
        where: { fixedAssetId: assetId }, select: { month: true, amount: true },
      })
      let postedCents = entries.reduce((sum, entry) => sum + centsFromDecimal(entry.amount), 0)
      let finalEntries: { month: string; amountCents: Cents }[] = []
      if (input.finalDepreciationCents && input.finalDepreciationCents > 0) {
        const disposalYear = input.disposedDate.slice(0, 4)
        if (entries.some(entry => entry.month.startsWith(disposalYear))) {
          throw new FixedAssetServiceError(
            'Depreciation was already posted in the disposal year; dispose without finalDepreciationCents.', 409)
        }
        const basisCalc = computeDepreciableBasis(
          centsFromDecimal(asset.costBasis), centsFromDecimal(asset.section179), asset.bonusPct)
        const priorCents = centsFromDecimal(asset.priorAccumulatedDepreciation)
        if (priorCents + postedCents + input.finalDepreciationCents > basisCalc.depreciableBasisCents) {
          throw new FixedAssetServiceError('Final depreciation would exceed the depreciable basis.', 400)
        }
        try {
          finalEntries = spreadAnnualDepreciation({
            annualCents: input.finalDepreciationCents,
            year: Number(disposalYear),
            placedInServiceDate: isoDay(asset.placedInServiceDate),
            disposedDate: input.disposedDate,
          })
        } catch (error) {
          return mapEngineError(error)
        }
        await assertDatesUnlocked(tx, userId, finalEntries.map(row => monthEndDate(row.month)))
        await tx.depreciationEntry.createMany({
          data: finalEntries.map(row => ({
            fixedAssetId: assetId, userId, month: row.month,
            amount: centsToString(row.amountCents), basis: 'PREPARER',
          })),
        })
        postedCents += input.finalDepreciationCents
      }

      let disposal: DisposalComputation
      try {
        disposal = computeDisposalGainLoss({
          costBasisCents: centsFromDecimal(asset.costBasis),
          section179Cents: centsFromDecimal(asset.section179),
          bonusPct: asset.bonusPct,
          priorAccumulatedDepreciationCents: centsFromDecimal(asset.priorAccumulatedDepreciation),
          postedDepreciationCents: postedCents,
          disposedDate: input.disposedDate,
          saleProceedsCents,
        })
      } catch (error) {
        return mapEngineError(error)
      }
      const updated = await tx.fixedAsset.update({
        where: { id: assetId },
        data: { disposedDate: utcDay(input.disposedDate), saleProceeds: centsToString(saleProceedsCents) },
      })
      return { asset: serializeFixedAsset(updated, await ownedProjectIdSet(tx, userId, [updated.projectId])), disposal, finalEntries, postedDepreciationCents: postedCents }
    })
  }

  /**
   * Convert legacy point-in-time `BalanceItem` fixed-asset rows for one
   * workspace into LAND + building `FixedAsset` rows. Legacy NBV at
   * `asOfDate` is compared with the converted NBV; a mismatch (only possible
   * via an explicit accumulated-depreciation override, or land-only
   * conversion with legacy accumulated depreciation) requires an owner
   * explanation, recorded in the new assets' evidence. Legacy rows are left
   * untouched — the single-source rule in the statements layer ignores them
   * once register assets exist for the workspace.
   */
  async function convertLegacyItems(userId: string, input: {
    workspaceId: string | null
    /** YYYY-MM-DD conversion (valuation) date. */
    asOfDate: string
    /** Portion of legacy cost+improvements allocated to LAND, cents. */
    landCents: Cents
    buildingAssetClass?: FixedAssetClass
    /** Override for legacy accumulated depreciation (building prior). */
    accumulatedDepreciationCents?: Cents
    placedInServiceDate?: string | null
    landPlacedInServiceDate?: string | null
    explanation?: string | null
  }) {
    assertDay(input.asOfDate, 'asOfDate')
    const landCents = assertCentsValue(input.landCents, 'landCents')
    if (landCents < 0) throw new FixedAssetServiceError('Land allocation must not be negative.', 400)
    const buildingClass = input.buildingAssetClass ?? 'RESIDENTIAL_RENTAL_BUILDING'
    if (buildingClass === 'LAND') {
      throw new FixedAssetServiceError('The building asset class cannot be LAND; use landCents for the land portion.', 400)
    }
    if (input.accumulatedDepreciationCents !== undefined) {
      const accum = assertCentsValue(input.accumulatedDepreciationCents, 'accumulatedDepreciationCents')
      if (accum < 0) throw new FixedAssetServiceError('Accumulated depreciation must not be negative.', 400)
    }
    if (input.placedInServiceDate) assertDay(input.placedInServiceDate, 'placedInServiceDate')
    if (input.landPlacedInServiceDate) assertDay(input.landPlacedInServiceDate, 'landPlacedInServiceDate')

    return db.$transaction(async tx => {
      if (input.workspaceId) await requireOwnedProject(tx, userId, input.workspaceId)
      const ownedProjectIds = await ownedProjectIdSet(tx, userId, [input.workspaceId])
      const existingAssets = await tx.fixedAsset.findFirst({
        where: { userId, projectId: input.workspaceId }, select: { id: true },
      })
      if (existingAssets) {
        throw new FixedAssetServiceError(
          'This workspace already has fixed assets; legacy conversion is a one-time migration and cannot run twice.', 409)
      }
      const items = await tx.balanceItem.findMany({
        where: {
          userId,
          projectId: input.workspaceId,
          kind: { in: ['FIXED_ASSET_COST', 'IMPROVEMENTS', 'ACCUMULATED_DEPRECIATION'] },
        },
        select: { id: true, kind: true, date: true, amount: true, currency: true },
        orderBy: [{ date: 'asc' }, { id: 'asc' }],
      })
      const latestAt = (kind: string) => {
        const candidates = items.filter(item => item.kind === kind && isoDay(item.date) <= input.asOfDate)
        return candidates.length ? candidates[candidates.length - 1] : null
      }
      const costItem = latestAt('FIXED_ASSET_COST')
      const improvementsItem = latestAt('IMPROVEMENTS')
      const accumulatedItem = latestAt('ACCUMULATED_DEPRECIATION')
      if (!costItem && !improvementsItem && !accumulatedItem) {
        throw new FixedAssetServiceError('No legacy fixed-asset balance items exist for this workspace at the conversion date.', 400)
      }
      const currencies = [...new Set([costItem, improvementsItem, accumulatedItem].filter(Boolean).map(item => item!.currency))]
      if (currencies.length > 1) {
        throw new FixedAssetServiceError('Legacy balance items span multiple currencies; convert one currency at a time.', 400)
      }
      const currency = currencies[0] ?? 'USD'
      const legacyCostCents = costItem ? centsFromDecimal(costItem.amount) : 0
      const legacyImprovementsCents = improvementsItem ? centsFromDecimal(improvementsItem.amount) : 0
      const legacyAccumulatedCents = accumulatedItem ? centsFromDecimal(accumulatedItem.amount) : 0
      if (legacyCostCents < 0 || legacyImprovementsCents < 0 || legacyAccumulatedCents < 0) {
        throw new FixedAssetServiceError('Legacy balance items must carry non-negative magnitudes.', 400)
      }
      const totalCostCents = legacyCostCents + legacyImprovementsCents
      if (landCents > totalCostCents) {
        throw new FixedAssetServiceError('Land allocation exceeds the legacy cost plus improvements.', 400)
      }
      const buildingCents = totalCostCents - landCents
      const buildingAccumulatedCents = input.accumulatedDepreciationCents ?? legacyAccumulatedCents
      const convertedNBVCents = totalCostCents - (buildingCents > 0 ? buildingAccumulatedCents : 0)
      const legacyNBVCents = totalCostCents - legacyAccumulatedCents
      const nbvMatches = convertedNBVCents === legacyNBVCents
      const explanation = nbvMatches ? null : assertEvidence(input.explanation)
      if (!nbvMatches && !explanation) {
        throw new FixedAssetServiceError(
          `Converted NBV (${centsToString(convertedNBVCents)}) does not match legacy NBV (${centsToString(legacyNBVCents)}). Provide an owner explanation for the difference.`, 400)
      }

      const buildingPlaced = input.placedInServiceDate
        ?? (improvementsItem ? isoDay(improvementsItem.date) : costItem ? isoDay(costItem.date) : input.asOfDate)
      const landPlaced = input.landPlacedInServiceDate
        ?? (costItem ? isoDay(costItem.date) : input.asOfDate)
      const lockDates: Date[] = []
      if (buildingCents > 0) lockDates.push(utcDay(buildingPlaced))
      if (landCents > 0) lockDates.push(utcDay(landPlaced))
      await assertDatesUnlocked(tx, userId, lockDates)

      const projectRow = input.workspaceId
        ? await tx.project.findFirst({ where: { id: input.workspaceId, userId }, select: { name: true } })
        : null
      const baseName = projectRow?.name ?? 'Converted property'
      const evidenceText = `Converted from legacy BalanceItem rows at ${input.asOfDate}. Legacy NBV ${centsToString(legacyNBVCents)}; converted NBV ${centsToString(convertedNBVCents)}.${nbvMatches ? ' NBV verified.' : ` Owner explanation: ${explanation}`}`

      const created: FixedAssetRecord[] = []
      if (landCents > 0) {
        resolveConfig({
          assetClass: 'LAND', placedInServiceDate: landPlaced, costBasisCents: landCents,
          section179Cents: 0, bonusPct: 0, method: 'NONE', convention: 'NONE', recoveryMonths: null,
          priorAccumulatedDepreciationCents: 0, disposedDate: null,
        })
        const land = await tx.fixedAsset.create({
          data: {
            userId, projectId: input.workspaceId, name: `${baseName} - land (converted)`,
            assetClass: 'LAND', method: 'NONE', convention: 'NONE', recoveryMonths: null, currency,
            placedInServiceDate: utcDay(landPlaced), costBasis: centsToString(landCents),
            bonusPct: 0, section179: '0.00', priorAccumulatedDepreciation: '0.00',
            provenance: 'CONVERTED', evidence: evidenceText,
          },
        })
        created.push(serializeFixedAsset(land, ownedProjectIds))
      }
      if (buildingCents > 0) {
        const schedule = resolveConfig({
          assetClass: buildingClass, placedInServiceDate: buildingPlaced, costBasisCents: buildingCents,
          section179Cents: 0, bonusPct: 0, priorAccumulatedDepreciationCents: buildingAccumulatedCents,
          disposedDate: null,
        })
        const building = await tx.fixedAsset.create({
          data: {
            userId, projectId: input.workspaceId, name: `${baseName} - building (converted)`,
            assetClass: schedule.assetClass, method: schedule.method, convention: schedule.convention,
            recoveryMonths: schedule.recoveryMonths, currency,
            placedInServiceDate: utcDay(buildingPlaced), costBasis: centsToString(buildingCents),
            bonusPct: 0, section179: '0.00',
            priorAccumulatedDepreciation: centsToString(buildingAccumulatedCents),
            priorAsOfDate: utcDay(input.asOfDate),
            provenance: 'CONVERTED', evidence: evidenceText,
          },
        })
        created.push(serializeFixedAsset(building, ownedProjectIds))
      }
      if (!created.length) {
        throw new FixedAssetServiceError('Legacy cost plus improvements is zero; nothing to convert.', 400)
      }
      return {
        workspaceId: input.workspaceId && ownedProjectIds.has(input.workspaceId) ? input.workspaceId : null,
        asOfDate: input.asOfDate,
        legacy: {
          costCents: legacyCostCents,
          improvementsCents: legacyImprovementsCents,
          accumulatedDepreciationCents: legacyAccumulatedCents,
          netBookValueCents: legacyNBVCents,
        },
        convertedNBVCents,
        nbvMatches,
        explanation,
        assets: created,
      }
    })
  }

  return {
    listFixedAssets,
    getFixedAsset,
    createFixedAsset,
    updateFixedAsset,
    deleteFixedAsset,
    previewDepreciationSchedule,
    promoteLinesToFixedAsset,
    postDepreciation,
    disposeFixedAsset,
    convertLegacyItems,
  }
}
