/**
 * PDF renderer for stored statement snapshots (SDD §8). Reads only the
 * persisted payload JSON and pins the document dates to the snapshot, so a
 * re-download is byte-identical forever.
 *
 * Sections: income statement · balance sheet + comparative · debt schedule ·
 * notes and attestation. Drafts carry a DRAFT watermark.
 *
 * Server-only: `@react-pdf/renderer` renderToBuffer.
 */

import { Document, Page, Text, View, StyleSheet, renderToBuffer } from '@react-pdf/renderer'
import type { StatementsSnapshotRow } from './render-xlsx'

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const asNumber = (value: unknown): number => Number(value ?? 0)

function fmt(cents: unknown): string {
  const value = asNumber(cents)
  const negative = value < 0
  const abs = Math.abs(value)
  const dollars = Math.trunc(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}${dollars}.${String(abs % 100).padStart(2, '0')}`
}

const S = StyleSheet.create({
  page: { fontFamily: 'Helvetica', fontSize: 8.5, color: '#111', padding: 42, backgroundColor: '#fff' },
  h1: { fontSize: 14, fontFamily: 'Helvetica-Bold' },
  h2: { fontSize: 10.5, fontFamily: 'Helvetica-Bold', marginTop: 14, marginBottom: 4 },
  muted: { color: '#666' },
  row: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: '#ddd', paddingVertical: 1.5 },
  label: { flex: 1, paddingRight: 8 },
  value: { width: 90, textAlign: 'right' },
  value2: { width: 80, textAlign: 'right' },
  bold: { fontFamily: 'Helvetica-Bold' },
  watermark: { position: 'absolute', top: 320, left: 110, transform: 'rotate(-30deg)', fontSize: 60, color: '#e5e5e5', fontFamily: 'Helvetica-Bold' },
  small: { fontSize: 7.5, color: '#666' },
})

export type StatementsPdfPayload = Record<string, unknown>

function Row({ label, value, bold = false, indent = false, comparative }: { label: string; value: string; bold?: boolean; indent?: boolean; comparative?: string }) {
  return (
    <View style={S.row}>
      <Text style={[S.label, bold ? S.bold : {}, indent ? { paddingLeft: 10 } : {}]}>{label}</Text>
      <Text style={[S.value, bold ? S.bold : {}]}>{value}</Text>
      {comparative !== undefined && <Text style={[S.value2, S.muted]}>{comparative}</Text>}
    </View>
  )
}

function IncomeStatementSection({ statement, modified = false }: { statement: Record<string, unknown>; modified?: boolean }) {
  return (
    <View>
      <Text style={S.h2}>Income statement</Text>
      <Text>{String(statement.label ?? '')}</Text>
      <Text style={S.muted}>{modified ? 'Book, modified cash basis · includes non-cash deposit income · unaudited · not reviewed or compiled by a CPA' : 'Book, cash basis · unaudited · not reviewed or compiled by a CPA'}</Text>
      {asArray(statement.revenue).map(asRecord).map(group => (
        <Row key={String(group.groupId)} label={String(group.groupName)} value={fmt(group.amountCents)} />
      ))}
      <Row label="Total revenue" value={fmt(asArray(statement.revenue).reduce<number>((total, group) => total + asNumber(asRecord(group).amountCents), 0))} bold />
      {asArray(statement.operatingExpenses).map(asRecord).map(group => (
        <Row key={String(group.groupId)} label={String(group.groupName)} value={fmt(group.amountCents)} />
      ))}
      <Row label="Net operating income" value={fmt(statement.netOperatingIncomeCents)} bold />
      {asArray(statement.interest).map(asRecord).map(group => (
        <Row key={String(group.groupId)} label={String(group.groupName)} value={fmt(group.amountCents)} />
      ))}
      <Row label="Depreciation (non-cash)" value={fmt(statement.depreciationCents)} />
      {asNumber(statement.disposalGainLossCents) !== 0 && (
        <Row label="Gain (loss) on disposal of fixed assets (non-cash)" value={fmt(statement.disposalGainLossCents)} />
      )}
      <Row label="Net income" value={fmt(statement.netIncomeCents)} bold />
      {asNumber(asRecord(statement.unclassified).netCents) !== 0 && (
        <Row label="Unclassified activity (net)" value={fmt(asRecord(statement.unclassified).netCents)} />
      )}
      <Text style={[S.small, { marginTop: 6 }]}>
        Memo — for discussion; the lender computes its own. EBITDA {fmt(asRecord(statement.memo).ebitdaCents)}
        {asRecord(statement.memo).annualDebtServiceCents === null
          ? '; annual debt service not shown (a debt is missing its payment).'
          : `; annual debt service ${fmt(asRecord(statement.memo).annualDebtServiceCents)}; coverage ${String(asRecord(statement.memo).dscr ?? 'n/a')}x.`}
      </Text>
    </View>
  )
}

function ComparativePnlSection({ comparison, scoped }: { comparison: Record<string, unknown>; scoped: boolean }) {
  const columns = asArray(comparison.columns).map(asRecord)
  if (columns.length === 0) return null
  const hasYtd = columns.some(column => column.id === 'PRIOR_YTD')
  const hasFy = columns.some(column => column.id === 'PRIOR_FY')
  type ColumnName = 'CURRENT' | 'PRIOR_YTD' | 'PRIOR_FY'
  const names: Record<ColumnName, string> = { CURRENT: 'Current YTD', PRIOR_YTD: 'Prior YTD', PRIOR_FY: 'Prior full year' }
  const cell = { width: 63, textAlign: 'right' as const }
  return <View break>
    <Text style={S.h2}>Comparative profit and loss</Text>
    <Text style={S.small}>Expense increases are positive. Empty or partial coverage does not establish zero activity.</Text>
    {scoped && <Text style={S.small}>Coverage refers to selected-account ledger activity, not non-cash items. See Notes for deposit scope.</Text>}
    {columns.map(column => {
      const period = asRecord(column.incomeStatement)
      return <Text style={S.small} key={String(column.id)}>{names[column.id as ColumnName]}: {String(period.from)} – {String(period.to)} · {String(column.coverageStatus)} · unclassified net {fmt(column.unclassifiedCents)} · {asArray(column.coverageGaps).length} coverage gaps</Text>
    })}
    <View style={[S.row, S.bold]}>
      <Text style={S.label}>Line</Text><Text style={cell}>Current YTD</Text>
      {hasYtd && <><Text style={cell}>Prior YTD</Text><Text style={cell}>Variance</Text><Text style={cell}>Variance %</Text></>}
      {hasFy && <Text style={cell}>Prior full year</Text>}
    </View>
    {asArray(comparison.lines).map(asRecord).map(line => <View style={S.row} key={String(line.key)} wrap={false}>
      <Text style={[S.label, line.kind === 'category' ? { paddingLeft: 10 } : S.bold]}>{String(line.label)}</Text><Text style={cell}>{fmt(line.currentCents)}</Text>
      {hasYtd && <><Text style={cell}>{fmt(line.priorYtdCents)}</Text><Text style={cell}>{fmt(line.varianceCents)}</Text>
        <Text style={cell}>{line.variancePctBps == null ? '—' : `${(Number(line.variancePctBps) / 100).toFixed(2)}%`}</Text></>}
      {hasFy && <Text style={cell}>{fmt(line.priorFyCents)}</Text>}
    </View>)}
  </View>
}

function BalanceSheetSection({ sheet }: { sheet: Record<string, unknown> }) {
  const opening = asRecord(sheet.opening)
  const openingAccounts = new Map(asArray(opening.accounts).map(asRecord).map(account => [String(account.accountId), account]))
  return (
    <View break>
      <Text style={S.h2}>Balance sheet as of {String(sheet.asOfDate)}</Text>
      <View style={[S.row, S.bold]}>
        <Text style={S.label} />
        <Text style={S.value}>{String(sheet.asOfDate)}</Text>
        <Text style={[S.value2, S.muted]}>{String(sheet.openingDate)}</Text>
      </View>
      <Text style={[S.small, { marginTop: 2 }]}>Assets</Text>
      {asArray(sheet.accounts).map(asRecord).filter(account => account.kind === 'CASH').map(account => (
        <Row key={String(account.accountId)} indent label={String(account.accountName)} value={fmt(account.balanceCents)}
          comparative={fmt(asRecord(openingAccounts.get(String(account.accountId))).balanceCents)} />
      ))}
      {asArray(sheet.fixedAssets).map(asRecord).map(asset => {
        const openingAsset = asArray(opening.fixedAssets).map(asRecord).find(candidate => candidate.workspaceId === asset.workspaceId)
        return <Row key={String(asset.workspaceId)} indent label={`${String(asset.label)} (net)`} value={fmt(asset.netCents)} comparative={fmt(openingAsset?.netCents)} />
      })}
      {asArray(sheet.escrowReserves).map(asRecord).map(reserve => {
        const openingReserve = asArray(opening.escrowReserves).map(asRecord).find(candidate => candidate.debtId === reserve.debtId)
        return <Row key={String(reserve.debtId)} indent label={`${String(reserve.creditor)} escrow reserve`} value={fmt(reserve.balanceCents)} comparative={fmt(openingReserve?.balanceCents)} />
      })}
      <Row label="Total assets" value={fmt(sheet.totalAssetsCents)} comparative={fmt(opening.totalAssetsCents)} bold />
      <Text style={[S.small, { marginTop: 6 }]}>Liabilities</Text>
      {asArray(sheet.accounts).map(asRecord).filter(account => account.kind === 'CREDIT_CARD').map(account => (
        <Row key={String(account.accountId)} indent label={`${String(account.accountName)} (owed)`} value={fmt(-asNumber(account.balanceCents))}
          comparative={fmt(-asNumber(asRecord(openingAccounts.get(String(account.accountId))).balanceCents))} />
      ))}
      {asArray(sheet.debts).map(asRecord).filter(debt => !debt.isCard).map(debt => {
        const openingDebt = asArray(opening.debts).map(asRecord).find(candidate => candidate.debtId === debt.debtId)
        return <Row key={String(debt.debtId)} indent label={String(debt.creditor)} value={fmt(debt.balanceCents)} comparative={fmt(openingDebt?.balanceCents)} />
      })}
      <Row indent label="Tenant security deposits held" value={fmt(sheet.depositsHeldCents)} comparative={fmt(opening.depositsHeldCents)} />
      <Row label="Total liabilities" value={fmt(sheet.totalLiabilitiesCents)} comparative={fmt(opening.totalLiabilitiesCents)} bold />
      <Text style={[S.small, { marginTop: 6 }]}>Equity</Text>
      <Row indent label={`Opening equity (${String(sheet.openingDate)})`} value={fmt(sheet.openingEquityCents)} comparative={fmt(opening.netAssetsCents)} />
      <Row indent label="Year-to-date net income" value={fmt(sheet.netIncomeCents)} comparative="" />
      <Row indent label="Owner contributions" value={fmt(sheet.contributionsCents)} comparative="" />
      <Row indent label="Owner draws" value={fmt(-asNumber(sheet.drawsCents))} comparative="" />
      <Row label="Expected equity" value={fmt(sheet.expectedEquityCents)} comparative="" bold />
      <Row label="Unreconciled difference" value={fmt(sheet.unreconciledDifferenceCents)} comparative="" bold />
      <Text style={[S.small, { marginTop: 4 }]}>
        The difference is a visible line, never hidden in equity. Difference attribution:
        roll-forward {fmt(asRecord(sheet.attribution).rollForwardCents)}; transfers {fmt(asRecord(sheet.attribution).transfersCents)};
        unclassified {fmt(asRecord(sheet.attribution).unclassifiedCents)}; debt {fmt(asRecord(sheet.attribution).debtCents)};
        deposits {fmt(asRecord(sheet.attribution).depositsCents)}; fixed assets {fmt(asRecord(sheet.attribution).fixedAssetsCents)};
        other items {fmt(asRecord(sheet.attribution).otherItemsCents)}{'escrowCents' in asRecord(sheet.attribution) && Number(asRecord(sheet.attribution).escrowCents) !== 0 ? <>; escrow {fmt(asRecord(sheet.attribution).escrowCents)}</> : null}.
      </Text>
    </View>
  )
}

function DebtScheduleSection({ sheet }: { sheet: Record<string, unknown> }) {
  return (
    <View break>
      <Text style={S.h2}>Debt schedule</Text>
      <View style={[S.row, S.bold]}>
        <Text style={{ flex: 1.4 }}>Creditor</Text>
        <Text style={{ flex: 1 }}>Kind</Text>
        <Text style={{ flex: 1 }}>Collateral</Text>
        <Text style={S.value2}>Rate</Text>
        <Text style={S.value2}>Payment</Text>
        <Text style={S.value}>Balance</Text>
        <Text style={{ width: 60, textAlign: 'right' }}>As of</Text>
      </View>
      {asArray(sheet.debts).map(asRecord).map(debt => (
        <View key={String(debt.debtId)} style={S.row}>
          <Text style={{ flex: 1.4 }}>{String(debt.creditor)}{debt.toBeRefinanced ? ' (refi)' : ''}</Text>
          <Text style={{ flex: 1 }}>{String(debt.kind).replace(/_/g, ' ').toLowerCase()}</Text>
          <Text style={{ flex: 1 }}>{debt.collateral ? String(debt.collateral) : '—'}</Text>
          <Text style={S.value2}>{debt.interestRatePct === null ? '—' : String(debt.interestRatePct)}</Text>
          <Text style={S.value2}>{debt.monthlyPaymentCents === null ? '—' : fmt(debt.monthlyPaymentCents)}</Text>
          <Text style={S.value}>{fmt(debt.balanceCents)}</Text>
          <Text style={{ width: 60, textAlign: 'right' }}>{debt.balanceDate ? String(debt.balanceDate) : 'none'}</Text>
        </View>
      ))}
      <Row label="Total (debts + cards)" value={fmt(sheet.scheduleTotalCents)} bold />
    </View>
  )
}

function NotesSection({ snapshot, payload }: { snapshot: StatementsSnapshotRow; payload: Record<string, unknown> }) {
  const notes = asRecord(payload.notes)
  const scope = asRecord(payload.scope)
  const disclosure = asRecord(notes.scopeDisclosure)
  const attestation = asRecord(snapshot.attestation)
  return (
    <View break>
      <Text style={S.h2}>Notes</Text>
      <Text>{String(notes.basis ?? 'Book, cash basis.')} · {String(notes.disclaimer ?? 'Prepared by management. Unaudited; not reviewed or compiled by a CPA.')}</Text>
      <Text style={S.small}>Entity {String(scope.entityName)} · as of {String(scope.asOfDate)} · {String(notes.cutoff ?? '')}</Text>
      <Text style={[S.small, { marginTop: 6 }]}>
        In scope: {asArray(scope.accountIds).length} account(s). Personal/owner projects: {asArray(scope.personalWorkspaceIds).length}.
      </Text>
      {['accounts', 'deposits', 'otherItems'].map(key => typeof disclosure[key] === 'string' && (
        <Text key={key} style={S.small}>{String(disclosure[key])}</Text>
      ))}
      {asArray(payload.waivers).map(asRecord).map(waiver => (
        <Text key={`${waiver.code}:${waiver.subjectKey}`} style={S.small}>
          Waiver — {String(waiver.code)} ({String(waiver.subjectKey)}): {String(waiver.explanation)}
        </Text>
      ))}
      <Text style={[S.small, { marginTop: 6 }]}>Anchor evidence:</Text>
      {asArray(notes.anchorEvidence).map(evidence => (
        <Text key={asArray(evidence).join(':')} style={S.small}>{asArray(evidence).join(' · ')}</Text>
      ))}
      {payload.version === '2026.2' && <VarianceNotesSection payload={payload} />}
      <Text style={[S.small, { marginTop: 6 }]}>Content hash {snapshot.contentHash} · revision {snapshot.revision} · {snapshot.isDraft ? 'DRAFT' : 'ISSUED'}</Text>
      <Text style={[S.h2, { marginTop: 16 }]}>Owner attestation</Text>
      {Object.keys(attestation).length > 0 ? (
        <>
          <Text>{String(attestation.statement ?? '')}</Text>
          <Text style={[S.small, { marginTop: 4 }]}>{String(attestation.name)} — {String(attestation.title)} — signed {String(attestation.signedAt)}</Text>
        </>
      ) : (
        <>
          <Text>&ldquo;I certify that these statements are true and complete to the best of my knowledge.&rdquo;</Text>
          <Text style={[S.small, { marginTop: 4 }]}>Name: ____________________ Title: ____________________ Date: ____________</Text>
        </>
      )}
    </View>
  )
}

function VarianceNotesSection({ payload }: { payload: Record<string, unknown> }) {
  const comparison = asRecord(payload.comparatives)
  const issued = asRecord(comparison.issuedPrior)
  const labels = new Map(asArray(comparison.lines).map(asRecord).map(line => [line.key, line.label]))
  const notes = asArray(payload.varianceNotes).map(asRecord)
  return <>
    {Object.keys(issued).length > 0 && <Text style={S.small}>Prior full-year net income less issued rev {String(issued.revision)}: {fmt(issued.differenceCents)}.{issued.scopeDiffers ? ' Scope or depreciation setting differs.' : ''}</Text>}
    {notes.length > 0 && <Text style={S.h2}>Variance notes</Text>}
    {notes.map(note => <Text key={JSON.stringify([note.lineKey, note.column])} style={S.small}>
      {String(labels.get(note.lineKey) ?? note.lineKey)} ({String(note.column)}): {String(note.text)}
    </Text>)}
  </>
}

function StatementsDocument({ snapshot, payload }: { snapshot: StatementsSnapshotRow; payload: Record<string, unknown> }) {
  const scope = asRecord(payload.scope)
  const notes = asRecord(payload.notes)
  const scoped = Boolean(notes.scopeDisclosure)
  const statement = asRecord(payload.incomeStatement)
  const modified = scoped ? asArray(statement.revenue).some(group => asRecord(group).groupId === 'non-cash:deposit-income') :
    payload.version === '2026.2' && String(notes.basis).includes('non-cash deposit income')
  const created = snapshot.createdAt
  return (
    <Document
      title={`Financial statements — ${String(scope.entityName ?? '')}`}
      author={String(asRecord(snapshot.attestation).name ?? 'Backoffice')}
      creationDate={created}
      modificationDate={created}
    >
      <Page size="LETTER" style={S.page}>
        {snapshot.isDraft && <Text style={S.watermark} fixed>DRAFT</Text>}
        <Text style={S.h1}>{String(scope.entityName ?? 'Financial statements')}</Text>
        <Text style={S.muted}>
          Interim financial statements · as of {String(scope.asOfDate)} · {String(scope.currency ?? '')} · prepared by management; unaudited
        </Text>
        <IncomeStatementSection statement={statement} modified={modified} />
        {payload.version === '2026.2' && Boolean(payload.comparatives) && <ComparativePnlSection comparison={asRecord(payload.comparatives)} scoped={scoped} />}
        <BalanceSheetSection sheet={asRecord(payload.balanceSheet)} />
        <DebtScheduleSection sheet={asRecord(payload.balanceSheet)} />
        <NotesSection snapshot={snapshot} payload={payload} />
      </Page>
    </Document>
  )
}

export async function generateStatementsPdf(snapshot: StatementsSnapshotRow): Promise<Buffer> {
  const payload = asRecord(snapshot.payload)
  const buffer = await renderToBuffer(<StatementsDocument snapshot={snapshot} payload={payload} />)
  return Buffer.from(buffer)
}
