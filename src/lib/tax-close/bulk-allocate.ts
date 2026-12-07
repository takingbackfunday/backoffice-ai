import type { StatementRole } from '@/lib/financial-statements/types'
import { evaluateWarnings, isRentCategory, type WarningRow } from '@/lib/tax-warnings/registry'
import { isScheduleUnit, isSharedOverhead } from '@/lib/workspaces/accounting-role'
import type { AllocationLineInput } from './allocate'
import { assertCents } from './types'

type Source = WarningRow & {
  accountId: string
  updatedAt: string
  workspaceId: string | null
  activeVersion: number | null
  canRederive?: boolean
  deposit?: { leaseId: string; workspaceId: string; amountCents: number; kind: 'HELD' | 'RETURNED' }
  /** Set on split-row derivation sources; null for unsplit rows (SDD §3.9). */
  splitId?: string | null
  /** The split line's display order; persisted as the allocation line's sortOrder. */
  splitSortOrder?: number
  /** `Transaction.splitRevision` at read time; recorded on applied sets. */
  splitRevision?: number
}
type ExceptionCode = 'ACTIVE_ALLOCATION' | 'MOVEMENT' | 'GUARDRAIL' | 'MISSING_CATEGORY' | 'DEPOSIT_EVIDENCE' |
  'PROJECT_ATTRIBUTION' | 'MISSING_FILING_OWNER' | 'OUT_OF_PROPERTY_SCOPE' | 'ZERO_AMOUNT' | 'UNSUPPORTED_TREATMENT'
type ProposedLine = AllocationLineInput & { workspaceId: string | null; treatment: Exclude<AllocationLineInput['treatment'], 'unresolved'> }
type Selection = { sourceFingerprint: ReturnType<typeof allocationSourceFingerprint>; line: ProposedLine; offset: boolean }
type Group = { treatment: ProposedLine['treatment']; workspaceId: string | null; categoryId: string; currency: string;
  offset: boolean; count: number; signedCents: number; exampleIds: string[] }
const excludedRoles = new Set<StatementRole>(['TRANSFER', 'CARD_PAYMENT', 'OWNER_DRAW', 'OWNER_CONTRIBUTION', 'LOAN_PROCEEDS', 'LOAN_PRINCIPAL', 'CAPITAL_PURCHASE'])

/** `transactionId`, or `${transactionId}:${splitId}` for a split line. */
export function allocationSourceLineId(source: Pick<Source, 'transactionId' | 'splitId'>) {
  return source.splitId ? `${source.transactionId}:${source.splitId}` : source.transactionId
}

/**
 * Fixed-order source projection used for review and stale checks. Never
 * includes memo text. The split fields are appended so existing index-based
 * readers keep working (SDD §3.2: a split edit makes the batch stale).
 */
export function allocationSourceFingerprint(source: Source) {
  return [source.transactionId, source.accountId, source.date, source.amountCents, source.updatedAt,
    source.category?.id ?? null, source.workspaceId, source.activeVersion,
    source.splitId ?? null, source.splitRevision ?? 0, source.splitSortOrder ?? 0] as const
}

type LineOutcome =
  | { kind: 'selected'; line: ProposedLine; offset: boolean }
  | { kind: 'exception'; reason: ExceptionCode; warningCodes?: string[] }

type DerivationInput = {
  rows: readonly Source[]
  selection?: ReadonlySet<string>
  filingOwner?: string | null
  filingOwnersByProject?: ReadonlyMap<string, string>
  closeWorkspaceId?: string | null
}

/**
 * A conservative partition, not an allocation write. Informational timing
 * warnings do not disqualify rows. Split rows derive one line per split line;
 * a split transaction is all-or-nothing — if any of its lines is an exception
 * the whole transaction stays an exception, so an applied set always covers
 * every split line of its row.
 */
export function deriveAllocationBatch(input: DerivationInput) {
  const selected: Selection[] = []
  const exceptions: { transactionId: string; reason: ExceptionCode; amountCents: number; currency: string; warningCodes?: string[] }[] = []
  const groups = new Map<string, Group>()
  const warningByRow = new Map<string, string[]>()
  for (const warning of evaluateWarnings({ rows: input.rows })) {
    if (warning.severity !== 'warning') continue
    for (const id of warning.transactionIds) {
      const list = warningByRow.get(id) ?? []
      list.push(warning.code)
      warningByRow.set(id, list)
    }
  }

  const deriveLine = (source: Source, warningCodes: string[] | undefined): LineOutcome => {
    const { currency, category, amountCents, workspaceId, matchedMovement, activeVersion, project, deposit } = source
    assertCents(amountCents, 'allocation source amount')
    const exception = (reason: ExceptionCode, codes?: string[]): LineOutcome =>
      ({ kind: 'exception', reason, ...(codes && { warningCodes: codes }) })
    if (matchedMovement) return exception('MOVEMENT')
    if (activeVersion !== null && !source.canRederive) return exception('ACTIVE_ALLOCATION')
    if (!amountCents) return exception('ZERO_AMOUNT')
    if (warningCodes?.length) return exception('GUARDRAIL', warningCodes)
    if (!category) return exception('MISSING_CATEGORY')

    let line: ProposedLine
    const role = category.statementRole
    if (role === 'DEPOSIT_HELD' || role === 'DEPOSIT_RETURNED') {
      if (!deposit || !deposit.leaseId || deposit.kind !== (role === 'DEPOSIT_HELD' ? 'HELD' : 'RETURNED') ||
        (amountCents > 0) !== (role === 'DEPOSIT_HELD') || deposit.amountCents !== Math.abs(amountCents)) {
        return exception('DEPOSIT_EVIDENCE')
      }
      line = { treatment: 'refundable_deposit', workspaceId: deposit.workspaceId, amountCents, depositRef: `lease:${deposit.leaseId}` }
    } else if ((role && excludedRoles.has(role)) || category.groupTaxType === 'non_deductible') {
      line = { treatment: 'excluded', workspaceId: null, amountCents }
    } else if (category.groupTaxType === 'expense' || isRentCategory(category)) {
      const treatment = category.groupTaxType === 'income' ? 'rent_income' : 'expense'
      if (!workspaceId || project?.id !== workspaceId || (!isScheduleUnit(project) && !(treatment === 'expense' && isSharedOverhead(project)))) {
        return exception('PROJECT_ATTRIBUTION')
      }
      const filingOwner = (input.filingOwnersByProject?.get(workspaceId) ?? input.filingOwner)?.trim()
      if (!filingOwner) return exception('MISSING_FILING_OWNER')
      line = { treatment, workspaceId, amountCents, filingOwner }
    } else return exception('UNSUPPORTED_TREATMENT')

    if (line.workspaceId && input.closeWorkspaceId && line.workspaceId !== input.closeWorkspaceId) return exception('OUT_OF_PROPERTY_SCOPE')
    const offset = (line.treatment === 'rent_income' && amountCents < 0) || (line.treatment === 'expense' && amountCents > 0)
    return { kind: 'selected', line, offset }
  }

  // Group by transaction; within a transaction, split lines sort by lineId.
  const byTransaction = new Map<string, Source[]>()
  const seen = new Set<string>()
  for (const source of [...input.rows].sort((a, b) => allocationSourceLineId(a).localeCompare(allocationSourceLineId(b)))) {
    const lineId = allocationSourceLineId(source)
    if (seen.has(lineId)) throw new Error('Allocation derivation requires unique source rows.')
    seen.add(lineId)
    const list = byTransaction.get(source.transactionId) ?? []
    list.push(source)
    byTransaction.set(source.transactionId, list)
  }

  for (const [transactionId, sources] of byTransaction) {
    if (input.selection && !input.selection.has(transactionId)) continue
    const warningCodes = warningByRow.get(transactionId)
    const outcomes = sources.map(source => deriveLine(source, warningCodes))
    if (sources.length === 1) {
      const [source] = sources
      const [outcome] = outcomes
      if (outcome.kind === 'exception') {
        exceptions.push({ transactionId, currency: source.currency, amountCents: source.amountCents, reason: outcome.reason,
          ...(outcome.warningCodes && { warningCodes: outcome.warningCodes }) })
        continue
      }
      select(source, outcome)
    } else {
      const failedIndex = outcomes.findIndex(outcome => outcome.kind === 'exception')
      if (failedIndex >= 0) {
        const failed = outcomes[failedIndex] as Extract<LineOutcome, { kind: 'exception' }>
        exceptions.push({ transactionId, currency: sources[failedIndex].currency, amountCents: sources[failedIndex].amountCents,
          reason: failed.reason, ...(failed.warningCodes && { warningCodes: failed.warningCodes }) })
        continue
      }
      for (let index = 0; index < sources.length; index += 1) {
        select(sources[index], outcomes[index] as Extract<LineOutcome, { kind: 'selected' }>)
      }
    }
  }

  function select(source: Source, outcome: Extract<LineOutcome, { kind: 'selected' }>) {
    const { line, offset } = outcome
    const { transactionId, currency, category } = source
    selected.push({ sourceFingerprint: allocationSourceFingerprint(source), line, offset })
    const key = JSON.stringify([line.treatment, line.workspaceId, category!.id, currency, offset])
    const group = groups.get(key) ?? { treatment: line.treatment, workspaceId: line.workspaceId, categoryId: category!.id,
      currency, offset, count: 0, signedCents: 0, exampleIds: [] }
    group.count++
    group.signedCents += line.amountCents
    if (group.exampleIds.length < 3) group.exampleIds.push(transactionId)
    groups.set(key, group)
  }

  return { selected, exceptions, groups: [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => group) }
}
