/**
 * XLSX renderer for stored statement snapshots (SDD §8). Reads only the
 * persisted payload JSON, so a re-download is byte-identical forever.
 *
 * Tabs: Income Statement, Balance Sheet, Debt Schedule, Notes, Roll-forward,
 * Bridge, Difference Attribution, Exceptions, Transactions.
 */

import * as XLSX from 'xlsx'

type Cell = XLSX.CellObject
const text = (value: unknown): Cell => ({ t: 's', v: value == null ? '' : String(value) })
const number = (value: number): Cell => ({ t: 'n', v: value })
const count = (value: unknown): Cell => number(Number(value ?? 0))
const money = (value: unknown): Cell => number(Number((Number(value ?? 0) / 100).toFixed(2)))
const boolean = (value: unknown): Cell => text(value ? 'Yes' : 'No')

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

export type StatementsSnapshotRow = {
  id: string
  revision: number
  contentHash: string
  isDraft: boolean
  createdAt: Date
  attestation: unknown
  payload: unknown
}

/** Render a stored snapshot. Reads only persisted JSON so it is reproducible. */
export function buildStatementsWorkbook(snapshot: StatementsSnapshotRow): Buffer {
  const payload = asRecord(snapshot.payload)
  const scope = asRecord(payload.scope)
  const statement = asRecord(payload.incomeStatement)
  const notes = asRecord(payload.notes)
  const sheet = asRecord(payload.balanceSheet)
  const opening = asRecord(sheet.opening)
  const workbook = XLSX.utils.book_new()

  // ── Income Statement ──────────────────────────────────────────────────────
  const isRows: Cell[][] = [[text(String(statement.label ?? 'Income statement')), text('')]]
  for (const group of asArray(statement.revenue).map(asRecord)) isRows.push([text(group.groupName), money(group.amountCents)])
  isRows.push([text('Total revenue'), money(asArray(statement.revenue).reduce<number>((total, group) => total + Number(asRecord(group).amountCents ?? 0), 0))])
  for (const group of asArray(statement.operatingExpenses).map(asRecord)) isRows.push([text(group.groupName), money(group.amountCents)])
  isRows.push([text('Net operating income'), money(statement.netOperatingIncomeCents)])
  for (const group of asArray(statement.interest).map(asRecord)) isRows.push([text(group.groupName), money(group.amountCents)])
  isRows.push([text('Depreciation (non-cash)'), money(statement.depreciationCents)])
  if (Number(statement.disposalGainLossCents ?? 0) !== 0) isRows.push([text('Gain (loss) on disposal of fixed assets (non-cash)'), money(statement.disposalGainLossCents)])
  isRows.push([text('Net income'), money(statement.netIncomeCents)])
  const unclassified = asRecord(statement.unclassified)
  isRows.push([text('Unclassified activity (net, separate line)'), money(unclassified.netCents)])
  const memo = asRecord(statement.memo)
  isRows.push([text('Memo — EBITDA'), money(memo.ebitdaCents)])
  isRows.push([text('Memo — annual debt service'), memo.annualDebtServiceCents === null ? text('not shown') : money(memo.annualDebtServiceCents)])
  isRows.push([text('Memo — coverage (indicative)'), memo.dscr === null ? text('not shown') : number(Number(memo.dscr))])
  for (const group of asArray(statement.revenue).map(asRecord)) {
    for (const category of asArray(group.categories).map(asRecord)) {
      isRows.push([text(`${group.groupName} — ${category.categoryName ?? 'Uncategorized'}`), money(category.amountCents)])
    }
  }
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(isRows), 'Income Statement')

  const comparison = payload.version === '2026.2' ? asRecord(payload.comparatives) : {}
  const columns = asArray(comparison.columns).map(asRecord)
  if (columns.length) {
    const hasYtd = columns.some(column => column.id === 'PRIOR_YTD')
    const hasFy = columns.some(column => column.id === 'PRIOR_FY')
    const rows: Cell[][] = [['Section', 'Line', 'Current YTD', ...(hasYtd ? ['Prior YTD', 'Variance', 'Variance %'] : []), ...(hasFy ? ['Prior full year'] : [])].map(text)]
    for (const line of asArray(comparison.lines).map(asRecord)) rows.push([text(line.section), text(line.kind === 'category' ? `  ${line.label}` : line.label), money(line.currentCents),
      ...(hasYtd ? [money(line.priorYtdCents), money(line.varianceCents), line.variancePctBps == null ? text('') : { t: 'n' as const, v: Number(line.variancePctBps) / 10_000, z: '0.00%' }] : []),
      ...(hasFy ? [money(line.priorFyCents)] : [])])
    // Gross unclassified columns appear only when a stored/new column carries
    // non-offsettable totals, so pre-existing payloads render byte-identically.
    const hasUnclassifiedGross = columns.some(column => Number(column.unclassifiedCount ?? 0) > 0)
    rows.push([], ['Column', 'Coverage', 'Start', 'End', 'Unclassified net', ...(hasUnclassifiedGross ? ['Unclassified lines', 'Unclassified gross'] : [])].map(text))
    for (const column of columns) {
      const period = asRecord(column.incomeStatement)
      // Blank, never 0, when a stored column carries no gross fields: absent
      // is unknown, not a proven zero (count() would otherwise print 0).
      rows.push([text(column.id), text(column.coverageStatus), text(period.from), text(period.to), money(column.unclassifiedCents),
        ...(hasUnclassifiedGross ? [
          typeof column.unclassifiedCount === 'number' ? count(column.unclassifiedCount) : text(''),
          typeof column.unclassifiedAbsCents === 'number' ? money(column.unclassifiedAbsCents) : text(''),
        ] : [])])
      for (const gap of asArray(column.coverageGaps).map(asRecord)) rows.push([text(column.id), text(gap.message)])
    }
    rows.push([text('Expense increases are positive. Empty or partial coverage does not establish zero activity.')])
    if (notes.scopeDisclosure) rows.push([text('Coverage refers to selected-account ledger activity, not non-cash items. See Notes for deposit scope.')])
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Comparative P&L')
  }

  // ── Balance Sheet (as-of + prior year-end comparative) ───────────────────
  const bsRows: Cell[][] = [[text(`As of ${sheet.asOfDate}`), text(`Opening ${sheet.openingDate}`)]]
  const openingAccounts = new Map(asArray(opening.accounts).map(asRecord).map(account => [String(account.accountId), account]))
  for (const account of asArray(sheet.accounts).map(asRecord)) {
    if (String(account.kind) !== 'CASH') continue
    bsRows.push([text(account.accountName), money(account.balanceCents), money(asRecord(openingAccounts.get(String(account.accountId))).balanceCents)])
  }
  for (const asset of asArray(sheet.fixedAssets).map(asRecord)) {
    const comparative = asArray(opening.fixedAssets).map(asRecord).find(candidate => candidate.workspaceId === asset.workspaceId)
    bsRows.push([text(`${asset.label} (net)`), money(asset.netCents), money(comparative?.netCents)])
  }
  for (const reserve of asArray(sheet.escrowReserves).map(asRecord)) {
    const comparative = asArray(opening.escrowReserves).map(asRecord).find(candidate => candidate.debtId === reserve.debtId)
    bsRows.push([text(`${reserve.creditor} escrow reserve`), money(reserve.balanceCents), money(comparative?.balanceCents)])
  }
  for (const item of asArray(sheet.otherAssets).map(asRecord)) {
    const comparative = asArray(opening.otherAssets).map(asRecord).find(candidate => candidate.label === item.label)
    bsRows.push([text(item.label), money(item.amountCents), money(comparative?.amountCents)])
  }
  bsRows.push([text('Total assets'), money(sheet.totalAssetsCents), money(opening.totalAssetsCents)])
  for (const account of asArray(sheet.accounts).map(asRecord)) {
    if (String(account.kind) !== 'CREDIT_CARD') continue
    bsRows.push([text(`${account.accountName} (owed)`), money(-Number(account.balanceCents ?? 0)), money(-Number(asRecord(openingAccounts.get(String(account.accountId))).balanceCents ?? 0))])
  }
  for (const debt of asArray(sheet.debts).map(asRecord)) {
    if (debt.isCard) continue
    const comparative = asArray(opening.debts).map(asRecord).find(candidate => candidate.debtId === debt.debtId)
    bsRows.push([text(String(debt.creditor)), money(debt.balanceCents), money(comparative?.balanceCents)])
  }
  bsRows.push([text('Tenant security deposits held'), money(sheet.depositsHeldCents), money(opening.depositsHeldCents)])
  for (const item of asArray(sheet.otherLiabilities).map(asRecord)) {
    const comparative = asArray(opening.otherLiabilities).map(asRecord).find(candidate => candidate.label === item.label)
    bsRows.push([text(item.label), money(item.amountCents), money(comparative?.amountCents)])
  }
  bsRows.push([text('Total liabilities'), money(sheet.totalLiabilitiesCents), money(opening.totalLiabilitiesCents)])
  bsRows.push([text(`Opening equity (${sheet.openingDate})`), money(sheet.openingEquityCents), money(opening.netAssetsCents)])
  bsRows.push([text('Year-to-date net income'), money(sheet.netIncomeCents), text('')])
  bsRows.push([text('Owner contributions'), money(sheet.contributionsCents), text('')])
  bsRows.push([text('Owner draws'), money(-Number(sheet.drawsCents ?? 0)), text('')])
  bsRows.push([text('Expected equity'), money(sheet.expectedEquityCents), text('')])
  bsRows.push([text('Unreconciled difference'), money(sheet.unreconciledDifferenceCents), text('')])
  bsRows.push([text('Net assets'), money(sheet.netAssetsCents), money(opening.netAssetsCents)])
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(bsRows), 'Balance Sheet')

  // ── Debt Schedule ────────────────────────────────────────────────────────
  const debtRows: Cell[][] = [[
    text('Creditor'), text('Kind'), text('Collateral'), text('Original amount'), text('Originated'),
    text('Rate %'), text('Monthly payment'), text('Maturity'), text('Status'), text('Balance'), text('Balance date'), text('Refinance'),
  ]]
  for (const debt of asArray(sheet.debts).map(asRecord)) {
    debtRows.push([
      text(debt.creditor), text(debt.kind), text(debt.collateral), money(debt.originalAmountCents), text(debt.originationDate),
      debt.interestRatePct === null ? text('') : number(Number(debt.interestRatePct)), money(debt.monthlyPaymentCents), text(debt.maturityDate),
      text(debt.status), money(debt.balanceCents), text(debt.balanceDate), boolean(debt.toBeRefinanced),
    ])
  }
  debtRows.push([text('Total (debts + cards)'), text(''), text(''), text(''), text(''), text(''), text(''), text(''), text(''), money(sheet.scheduleTotalCents), text(''), text('')])
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(debtRows), 'Debt Schedule')

  // ── Notes ────────────────────────────────────────────────────────────────
  const notesRows: Cell[][] = [
    [text('Snapshot ID'), text(snapshot.id)],
    [text('Revision'), number(snapshot.revision)],
    [text('Content hash'), text(snapshot.contentHash)],
    [text('Draft'), boolean(snapshot.isDraft)],
    [text('Created at'), text(snapshot.createdAt.toISOString())],
    [text('Entity'), text(scope.entityName)],
    [text('Basis'), text(notes.basis ?? scope.basis)],
    [text('As of'), text(scope.asOfDate)],
    [text('Cutoff'), text(notes.cutoff)],
    [text('Disclaimer'), text(notes.disclaimer)],
  ]
  const disclosure = asRecord(notes.scopeDisclosure)
  if (typeof disclosure.accounts === 'string') notesRows.push([text('Account scope'), text(disclosure.accounts)])
  if (typeof disclosure.deposits === 'string') notesRows.push([text('Deposit project scope'), text(disclosure.deposits)])
  if (typeof disclosure.otherItems === 'string') notesRows.push([text('Other statement items'), text(disclosure.otherItems)])
  for (const waiver of asArray(payload.waivers).map(asRecord)) {
    notesRows.push([text(`Waiver — ${waiver.code} (${waiver.subjectKey})`), text(waiver.explanation)])
  }
  for (const evidence of asArray(notes.anchorEvidence)) {
    notesRows.push([text('Anchor evidence'), text(asArray(evidence).join(' · '))])
  }
  if (payload.version === '2026.2') {
    const issuedPrior = asRecord(comparison.issuedPrior)
    if (Object.keys(issuedPrior).length) notesRows.push([text(`Prior full year — fresh net income less issued rev ${issuedPrior.revision}`), money(issuedPrior.differenceCents),
      text(issuedPrior.scopeDiffers ? 'Scope or depreciation setting differs.' : '')])
    const labels = new Map(asArray(comparison.lines).map(asRecord).map(line => [line.key, line.label]))
    for (const note of asArray(payload.varianceNotes).map(asRecord)) notesRows.push([text(`Variance note — ${labels.get(note.lineKey) ?? note.lineKey} (${note.column})`), text(note.text)])
  }
  const attestation = asRecord(snapshot.attestation)
  if (Object.keys(attestation).length > 0) {
    notesRows.push([text('Attestation'), text(`${attestation.name} — ${attestation.title}`)])
    notesRows.push([text('Signed at'), text(attestation.signedAt)])
    notesRows.push([text('Statement'), text(attestation.statement)])
    notesRows.push([text('Signature'), text('')])
  } else {
    notesRows.push([text('Attestation'), text('DRAFT — not issued, not signed.')])
  }
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(notesRows), 'Notes')

  // ── Roll-forward ─────────────────────────────────────────────────────────
  const rollRows: Cell[][] = [[text('Account'), text('From'), text('To'), text('Opening'), text('Activity'), text('Expected closing'), text('Closing anchor'), text('Difference'), text('Tie')]]
  for (const check of asArray(payload.rollForward).map(asRecord)) {
    rollRows.push([
      text(check.accountId), text(check.from), text(check.to), money(check.openingCents), money(check.activityCents),
      money(check.expectedClosingCents), money(check.actualClosingCents), money(check.differenceCents), boolean(check.ties),
    ])
  }
  if (rollRows.length === 1) rollRows.push([text('No anchor pairs in the close window.')])
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rollRows), 'Roll-forward')

  // ── Bridge ───────────────────────────────────────────────────────────────
  const bridgeRows: Cell[][] = [[text('Bucket'), text('Net'), text('Rows')]]
  let bridgeTotal = 0
  const classified = asArray(payload.classified).map(asRecord)
  for (const [bucket, value] of Object.entries(asRecord(payload.bucketTotals))) {
    bridgeTotal += Number(value ?? 0)
    const rows = classified.filter(line => line.bucket === bucket).length
    bridgeRows.push([text(bucket), money(value), count(rows)])
  }
  bridgeRows.push([text('Total (must equal gross activity)'), money(bridgeTotal), count(classified.length)])
  bridgeRows.push([text('Gross signed activity'), money(payload.grossActivityCents), text('')])
  bridgeRows.push([text('Ties'), boolean(bridgeTotal === Number(payload.grossActivityCents ?? 0)), text('')])
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(bridgeRows), 'Bridge')

  // ── Difference Attribution ───────────────────────────────────────────────
  const attribution = asRecord(sheet.attribution)
  const subjects = asRecord(attribution.subjects)
  const attributionRows: Cell[][] = [[text('Component'), text('Amount')], [text('Roll-forward (imports)'), money(attribution.rollForwardCents)]]
  for (const [label, key] of [
    ['Transfers', 'transfersCents'], ['Unclassified', 'unclassifiedCents'], ['Debt', 'debtCents'],
    ['Deposits', 'depositsCents'], ['Fixed assets', 'fixedAssetsCents'], ['Other items', 'otherItemsCents'],
  ] as const) {
    attributionRows.push([text(label), money(attribution[key])])
  }
  // R3 8th bucket: printed only when nonzero (the disposal-row precedent),
  // so snapshots frozen before R3 — and clean escrow books — render unchanged.
  if ('escrowCents' in attribution && Number(attribution.escrowCents) !== 0) {
    attributionRows.push([text('Escrow'), money(attribution.escrowCents)])
  }
  attributionRows.push([text('Total (unreconciled difference)'), money(attribution.totalCents)])
  attributionRows.push([text('Accounts involved'), count(asArray(subjects.accounts).length)])
  attributionRows.push([text('Debts involved'), count(asArray(subjects.debts).length)])
  attributionRows.push([text('Properties involved'), count(asArray(subjects.properties).length)])
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(attributionRows), 'Difference Attribution')

  // ── Exceptions ───────────────────────────────────────────────────────────
  const exceptionRows: Cell[][] = [[text('Type'), text('Code'), text('Subject'), text('Detail'), text('Status')]]
  const readiness = asRecord(payload.readiness)
  for (const [step, state] of Object.entries(asRecord(readiness.steps))) {
    void step
    const stepState = asRecord(state)
    for (const blocker of asArray(stepState.blockers).map(asRecord)) {
      exceptionRows.push([text('Blocker'), text(blocker.code), text(blocker.subjectKey), text(blocker.message), text(blocker.waived ? `Waived: ${blocker.waiverExplanation ?? ''}` : 'Open')])
    }
    for (const warning of asArray(stepState.warnings).map(asRecord)) {
      exceptionRows.push([text('Warning'), text(warning.code), text(warning.subjectKey), text(warning.message), text('Does not block')])
    }
  }
  for (const gap of asArray(payload.coverage).map(asRecord)) {
    exceptionRows.push([text('Coverage gap'), text(gap.kind), text(gap.subjectKey), text(gap.message), text('Confirmation needed')])
  }
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(exceptionRows), 'Exceptions')

  // ── Transactions ─────────────────────────────────────────────────────────
  const txRows: Cell[][] = [[text('Transaction'), text('Date'), text('Account'), text('Bucket'), text('Rule'), text('Group'), text('Category'), text('Project'), text('Amount')]]
  for (const line of classified) {
    txRows.push([
      text(line.transactionId), text(line.date), text(line.accountId), text(line.bucket), count(line.rule),
      text(line.groupName), text(line.categoryName), text(line.workspaceId), money(line.amountCents),
    ])
  }
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(txRows), 'Transactions')

  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
