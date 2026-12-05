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
}
type ExceptionCode = 'ACTIVE_ALLOCATION' | 'MOVEMENT' | 'GUARDRAIL' | 'MISSING_CATEGORY' | 'DEPOSIT_EVIDENCE' |
  'PROJECT_ATTRIBUTION' | 'MISSING_FILING_OWNER' | 'OUT_OF_PROPERTY_SCOPE' | 'ZERO_AMOUNT' | 'UNSUPPORTED_TREATMENT'
type ProposedLine = AllocationLineInput & { workspaceId: string | null; treatment: Exclude<AllocationLineInput['treatment'], 'unresolved'> }
type Selection = { sourceFingerprint: ReturnType<typeof allocationSourceFingerprint>; line: ProposedLine; offset: boolean }
type Group = { treatment: ProposedLine['treatment']; workspaceId: string | null; categoryId: string; currency: string;
  offset: boolean; count: number; signedCents: number; exampleIds: string[] }
const excludedRoles = new Set<StatementRole>(['TRANSFER', 'CARD_PAYMENT', 'OWNER_DRAW', 'OWNER_CONTRIBUTION', 'LOAN_PROCEEDS', 'LOAN_PRINCIPAL', 'CAPITAL_PURCHASE'])

/** Fixed-order source projection used for review and stale checks. Never includes memo text. */
export function allocationSourceFingerprint(source: Source) {
  return [source.transactionId, source.accountId, source.date, source.amountCents, source.updatedAt,
    source.category?.id ?? null, source.workspaceId, source.activeVersion] as const
}

/** A conservative partition, not an allocation write. Informational timing warnings do not disqualify rows. */
export function deriveAllocationBatch(input: {
  rows: readonly Source[]
  selection?: ReadonlySet<string>
  filingOwner?: string | null
  filingOwnersByProject?: ReadonlyMap<string, string>
  closeWorkspaceId?: string | null
}) {
  const selected: Selection[] = []
  const exceptions: { transactionId: string; reason: ExceptionCode; amountCents: number; currency: string; warningCodes?: string[] }[] = []
  const groups = new Map<string, Group>()
  const warningByRow = new Map<string, string[]>()
  const seen = new Set<string>()
  for (const warning of evaluateWarnings({ rows: input.rows })) {
    if (warning.severity !== 'warning') continue
    for (const id of warning.transactionIds) {
      const list = warningByRow.get(id) ?? []
      list.push(warning.code)
      warningByRow.set(id, list)
    }
  }

  for (const source of [...input.rows].sort((a, b) => a.transactionId.localeCompare(b.transactionId))) {
    if (input.selection && !input.selection.has(source.transactionId)) continue
    const { transactionId, currency, category, amountCents, workspaceId, matchedMovement, activeVersion, project, deposit } = source
    assertCents(amountCents, 'allocation source amount')
    if (seen.has(transactionId)) throw new Error('Allocation derivation requires unique source rows.')
    seen.add(transactionId)
    const exclude = (reason: ExceptionCode, warningCodes?: string[]) => exceptions.push({ transactionId, currency, amountCents, reason,
      ...(warningCodes && { warningCodes }) })
    if (matchedMovement) { exclude('MOVEMENT'); continue }
    if (activeVersion !== null && !source.canRederive) { exclude('ACTIVE_ALLOCATION'); continue }
    if (!amountCents) { exclude('ZERO_AMOUNT'); continue }
    const warningCodes = warningByRow.get(transactionId)
    if (warningCodes?.length) { exclude('GUARDRAIL', warningCodes); continue }
    if (!category) { exclude('MISSING_CATEGORY'); continue }

    let line: ProposedLine
    const role = category.statementRole
    if (role === 'DEPOSIT_HELD' || role === 'DEPOSIT_RETURNED') {
      if (!deposit || !deposit.leaseId || deposit.kind !== (role === 'DEPOSIT_HELD' ? 'HELD' : 'RETURNED') ||
        (amountCents > 0) !== (role === 'DEPOSIT_HELD') || deposit.amountCents !== Math.abs(amountCents)) {
        exclude('DEPOSIT_EVIDENCE'); continue
      }
      line = { treatment: 'refundable_deposit', workspaceId: deposit.workspaceId, amountCents, depositRef: `lease:${deposit.leaseId}` }
    } else if ((role && excludedRoles.has(role)) || category.groupTaxType === 'non_deductible') {
      line = { treatment: 'excluded', workspaceId: null, amountCents }
    } else if (category.groupTaxType === 'expense' || isRentCategory(category)) {
      const treatment = category.groupTaxType === 'income' ? 'rent_income' : 'expense'
      if (!workspaceId || project?.id !== workspaceId || (!isScheduleUnit(project) && !(treatment === 'expense' && isSharedOverhead(project)))) {
        exclude('PROJECT_ATTRIBUTION'); continue
      }
      const filingOwner = (input.filingOwnersByProject?.get(workspaceId) ?? input.filingOwner)?.trim()
      if (!filingOwner) { exclude('MISSING_FILING_OWNER'); continue }
      line = { treatment, workspaceId, amountCents, filingOwner }
    } else { exclude('UNSUPPORTED_TREATMENT'); continue }

    if (line.workspaceId && input.closeWorkspaceId && line.workspaceId !== input.closeWorkspaceId) { exclude('OUT_OF_PROPERTY_SCOPE'); continue }
    const offset = (line.treatment === 'rent_income' && amountCents < 0) || (line.treatment === 'expense' && amountCents > 0)
    selected.push({ sourceFingerprint: allocationSourceFingerprint(source), line, offset })
    const key = JSON.stringify([line.treatment, line.workspaceId, category.id, currency, offset])
    const group = groups.get(key) ?? { treatment: line.treatment, workspaceId: line.workspaceId, categoryId: category.id,
      currency, offset, count: 0, signedCents: 0, exampleIds: [] }
    group.count++
    group.signedCents += amountCents
    if (group.exampleIds.length < 3) group.exampleIds.push(transactionId)
    groups.set(key, group)
  }
  return { selected, exceptions, groups: [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => group) }
}
