import { periodDepreciationCents } from './balance-sheet'
import { buildIncomeStatement } from './income-statement'
import { depositNonCashItems, disposalNonCashItems, escrowNonCashItems } from './non-cash'
import { coverageGaps } from './readiness'
import type { StatementsEngineInput } from './preview'
import type { ClassifiedLine, ComparativeId, CoverageGap, IncomeStatement, StatementRowInput } from './types'

export type PnlColumnId = 'CURRENT' | ComparativeId
export const PNL_COLUMN_LABEL: Record<PnlColumnId, string> = { CURRENT: 'Current YTD', PRIOR_YTD: 'Prior YTD', PRIOR_FY: 'Prior full year' }
export type ComparativeColumn = {
  id: PnlColumnId; incomeStatement: IncomeStatement; coverageStatus: 'complete' | 'partial' | 'empty';
  unclassifiedCents: number; coverageGaps: CoverageGap[];
  /**
   * Non-offsettable unclassified totals (optional so stored historical
   * snapshot payloads stay compatible): opposite-signed remainders net
   * `unclassifiedCents` to 0 but remain visible here. Absent means unknown
   * (older payload), never a proven zero.
   */
  unclassifiedCount?: number; unclassifiedAbsCents?: number;
}
export type AlignedPnlLine = {
  key: string; label: string; kind: 'group' | 'category' | 'total'; section: 'Revenue' | 'Operating expenses' | 'Interest' | 'Totals';
  currentCents: number; priorYtdCents: number | null; varianceCents: number | null; variancePctBps: number | null; priorFyCents: number | null;
}
export type ComparativePnl = {
  columns: ComparativeColumn[]; lines: AlignedPnlLine[];
  issuedPrior?: { revision: number; netIncomeCents: number; differenceCents: number; scopeDiffers: boolean };
}

export function priorPeriodRanges(year: number, asOf: string, enabled: ComparativeId[]) {
  const from = `${year - 1}-01-01`
  const month = Number(asOf.slice(5, 7))
  const ytd = new Date(Date.UTC(year - 1, month, 0)).toISOString().slice(0, 10)
  return (['PRIOR_YTD', 'PRIOR_FY'] as const).filter(id => enabled.includes(id)).map(id => ({ id, from, through: id === 'PRIOR_FY' ? `${year - 1}-12-31` : ytd }))
}

/** Round signed basis points with integer arithmetic, including negative half ties. */
export function varianceBasisPoints(varianceCents: number, priorCents: number) {
  if (priorCents === 0) return null
  const denominator = BigInt(Math.abs(priorCents))
  const numerator = BigInt(Math.abs(varianceCents)) * BigInt(10_000)
  return Math.sign(varianceCents) * Number((BigInt(2) * numerator + denominator) / (BigInt(2) * denominator))
}

type LineMeta = Pick<AlignedPnlLine, 'key' | 'label' | 'kind' | 'section'>
function flatten(statement: IncomeStatement) {
  const output = new Map<string, LineMeta & { cents: number }>()
  const add = (key: string, label: string, kind: LineMeta['kind'], section: LineMeta['section'], cents: number) => output.set(key, { key, label, kind, section, cents })
  const groups = (section: LineMeta['section'], groupList: IncomeStatement['revenue'], sign: number) => {
    for (const group of groupList) {
      add(JSON.stringify([section, group.groupId]), group.groupName, 'group', section, sign * group.amountCents)
      for (const category of group.categories) add(JSON.stringify([section, group.groupId, category.categoryId ?? ['name', category.categoryName]]),
        category.categoryName ?? 'Uncategorized', 'category', section, sign * category.amountCents)
    }
  }
  groups('Revenue', statement.revenue, 1)
  add('total:revenue', 'Total revenue', 'total', 'Revenue', statement.revenue.reduce((sum, group) => sum + group.amountCents, 0))
  groups('Operating expenses', statement.operatingExpenses, -1)
  add('total:opex', 'Total operating expenses', 'total', 'Operating expenses', -statement.operatingExpenses.reduce((sum, group) => sum + group.amountCents, 0))
  groups('Interest', statement.interest, -1)
  add('total:noi', 'Net operating income', 'total', 'Totals', statement.netOperatingIncomeCents)
  if (statement.depreciationCents) add('total:depreciation', 'Depreciation (non-cash)', 'total', 'Totals', -statement.depreciationCents)
  add('total:net-income', 'Net income', 'total', 'Totals', statement.netIncomeCents)
  return output
}

export function alignComparativePnl(columns: ComparativeColumn[]): AlignedPnlLine[] {
  const byColumn = new Map(columns.map(column => [column.id, flatten(column.incomeStatement)]))
  const keys = new Map<string, LineMeta>()
  for (const column of byColumn.values()) for (const { key, label, kind, section } of column.values()) {
    if (!keys.has(key)) keys.set(key, { key, label, kind, section })
  }
  const sectionOrder = ['Revenue', 'Operating expenses', 'Interest', 'Totals']
  const ordered = [...keys.values()].sort((a, b) => sectionOrder.indexOf(a.section) - sectionOrder.indexOf(b.section) ||
    Number(a.kind === 'total') - Number(b.kind === 'total') ||
    (a.section === 'Totals' ? ['total:noi', 'total:depreciation', 'total:net-income'].indexOf(a.key) - ['total:noi', 'total:depreciation', 'total:net-income'].indexOf(b.key) :
      a.key.localeCompare(b.key, 'en', { ignorePunctuation: true }) || Number(a.kind === 'category') - Number(b.kind === 'category')))
  return ordered.map(meta => {
    const currentCents = byColumn.get('CURRENT')?.get(meta.key)?.cents ?? 0
    const priorYtdCents = byColumn.has('PRIOR_YTD') ? byColumn.get('PRIOR_YTD')?.get(meta.key)?.cents ?? 0 : null
    const priorFyCents = byColumn.has('PRIOR_FY') ? byColumn.get('PRIOR_FY')?.get(meta.key)?.cents ?? 0 : null
    const varianceCents = priorYtdCents === null ? null : currentCents - priorYtdCents
    return { ...meta, currentCents, priorYtdCents, priorFyCents, varianceCents,
      variancePctBps: varianceCents === null || priorYtdCents === null ? null : varianceBasisPoints(varianceCents, priorYtdCents) }
  })
}

export function buildComparativePnl(input: StatementsEngineInput, current: IncomeStatement, priorLines: ClassifiedLine[], currentGaps: CoverageGap[], currentLines?: ClassifiedLine[]): ComparativePnl | undefined {
  if (!input.comparativeRows || !input.scope.comparatives.length) return undefined
  function column(id: PnlColumnId, statement: IncomeStatement, rows: StatementRowInput[], gaps: CoverageGap[],
    columnLines?: ClassifiedLine[], from?: string, through?: string): ComparativeColumn {
    const unclassifiedLines = columnLines && from && through
      ? columnLines.filter(line => line.bucket === 'UNCLASSIFIED' && line.date >= from && line.date <= through)
      : undefined
    return { id, incomeStatement: statement, coverageStatus: !rows.length ? 'empty' : gaps.length ? 'partial' : 'complete',
      unclassifiedCents: statement.unclassified.netCents, coverageGaps: gaps,
      ...(unclassifiedLines ? {
        unclassifiedCount: unclassifiedLines.length,
        unclassifiedAbsCents: unclassifiedLines.reduce((total, line) => total + Math.abs(line.amountCents), 0),
      } : {}) }
  }
  // CURRENT gross comes from the current classified lines when supplied;
  // without them the fields stay absent rather than implying a proven zero.
  const columns = [column('CURRENT', current, input.rows, currentGaps, currentLines, `${input.scope.fiscalYear}-01-01`, input.scope.asOfDate)]
  for (const { id, from, through } of priorPeriodRanges(input.scope.fiscalYear, input.scope.asOfDate, input.scope.comparatives)) {
    const rows = input.comparativeRows.filter(row => row.date >= from && row.date <= through)
    const depreciationCents = -periodDepreciationCents(input.balanceItems, input.fixedAssets ?? [], `${input.scope.fiscalYear - 2}-12-31`, through)
    const statement = buildIncomeStatement({ from, to: through, lines: priorLines, groups: input.groups,
      depreciationCents, includeDepreciation: input.scope.includeDepreciation, annualDebtServiceCents: null,
      nonCashItems: [
        ...depositNonCashItems(input.depositEvents ?? [], from, through),
        ...disposalNonCashItems(input.fixedAssets ?? [], from, through),
        ...escrowNonCashItems(input.escrowEntries ?? [], from, through),
      ] })
    columns.push(column(id, statement, rows, coverageGaps(input.accounts, rows, input.scope.fiscalYear - 1, through), priorLines, from, through))
  }
  return { columns, lines: alignComparativePnl(columns) }
}
