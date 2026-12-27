import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import * as XLSX from 'xlsx'
import { buildStatementsPreview } from './preview'
import { buildStatementsWorkbook, StatementsSnapshotRow } from './render-xlsx'
import { canonicalizePdfStreamOrder, generateStatementsPdf } from './render-pdf'
import { AccountInfo, CategoryGroupInfo, MovementMatchInput, StatementsPreview, StatementRowInput } from './types'
import type { StatementsEngineInput } from './preview'

// ── A small complete fixture payload, mirroring what freeze persists ────────

const groups: CategoryGroupInfo[] = [
  { id: 'g-rent', name: 'Rental income', sortOrder: 0, taxType: 'income', scheduleRef: 'E' },
  { id: 'g-ins', name: 'Insurance', sortOrder: 1, taxType: 'expense', scheduleRef: 'C,E' },
  { id: 'g-nd', name: 'Transfers & non-deductible', sortOrder: 20, taxType: 'non_deductible', scheduleRef: 'none' },
]
const cats = {
  rent: { id: 'c-rent', name: 'Rents received', statementRole: null, groupId: 'g-rent', groupName: 'Rental income', groupTaxType: 'income' as const },
  insurance: { id: 'c-ins', name: 'Property insurance', statementRole: null, groupId: 'g-ins', groupName: 'Insurance', groupTaxType: 'expense' as const },
  draw: { id: 'c-draw', name: "Owner's draw / distribution", statementRole: 'OWNER_DRAW' as const, groupId: 'g-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible' as const },
}
const accounts: AccountInfo[] = [{ id: 'checking', name: 'Business Checking', kind: 'CASH', currency: 'USD' }]

function row(transactionId: string, date: string, amountCents: number, category: StatementRowInput['category'], workspaceId: string | null = null): StatementRowInput {
  return { transactionId, accountId: 'checking', date, amountCents, category, workspaceId, description: transactionId, legacyLabel: null }
}

const engineInput: StatementsEngineInput = {
  scope: {
    entityName: 'GMAS Properties', basis: 'CASH', fiscalYear: 2026, asOfDate: '2026-03-31', currency: 'USD',
    accountIds: ['checking'], personalWorkspaceIds: [], comparatives: [], includeDepreciation: true,
  },
  today: '2026-04-10',
  accounts, groups,
  rows: [
    row('rent-jan', '2026-01-05', 250_000, cats.rent, 'prop-a'),
    row('insurance-feb', '2026-02-10', -50_000, cats.insurance, 'prop-a'),
    row('draw-mar', '2026-03-05', -20_000, cats.draw),
  ],
  balanceRows: [],
  anchors: [
    { id: 'ck-o', accountId: 'checking', date: '2025-12-31', balanceCents: 100_000, source: 'STATEMENT', evidence: 'Dec 2025 statement' },
    { id: 'ck-d', accountId: 'checking', date: '2026-03-31', balanceCents: 280_000, source: 'STATEMENT', evidence: 'Mar 2026 statement' },
  ],
  debts: [],
  balanceItems: [
    { id: 'cost', workspaceId: 'prop-a', kind: 'FIXED_ASSET_COST', label: 'Purchase price', date: '2024-06-01', amountCents: 1_000_000, evidence: 'Closing statement' },
    { id: 'acc-o', workspaceId: 'prop-a', kind: 'ACCUMULATED_DEPRECIATION', label: 'Accumulated', date: '2025-12-31', amountCents: 50_000, evidence: null },
    { id: 'acc-d', workspaceId: 'prop-a', kind: 'ACCUMULATED_DEPRECIATION', label: 'Accumulated', date: '2026-03-31', amountCents: 60_000, evidence: null },
  ],
  properties: [{ workspaceId: 'prop-a', name: 'Duplex', purchasePriceCents: 1_000_000, purchaseDate: '2024-06-01' }],
  leases: [],
  waivers: [],
}
engineInput.balanceRows = engineInput.rows.map(entry => ({
  transactionId: entry.transactionId, accountId: entry.accountId, date: entry.date, amountCents: entry.amountCents,
}))

const preview: StatementsPreview = buildStatementsPreview(engineInput)

function payloadFor(previewData: StatementsPreview) {
  return {
    kind: 'financial-statements',
    version: '2026.1',
    scope: { setId: 'set-1', ...previewData.scope },
    incomeStatement: previewData.incomeStatement,
    balanceSheet: previewData.balanceSheet,
    debtSchedule: previewData.balanceSheet.debts,
    classified: previewData.classified,
    bucketTotals: previewData.bucketTotals,
    grossActivityCents: previewData.grossActivityCents,
    readiness: previewData.readiness,
    coverage: previewData.coverage,
    rollForward: previewData.rollForward,
    waivers: [],
    notes: {
      disclaimer: 'Prepared by management. Unaudited; not reviewed or compiled by a CPA.',
      basis: 'Book, cash basis. Not tax return figures.', asOfDate: previewData.scope.asOfDate,
      cutoff: `Ledger data through ${previewData.scope.asOfDate}.`,
      anchorEvidence: [['checking', '2025-12-31', 'Dec 2025 statement']],
    },
    inputsDigest: {},
  }
}

const snapshot = (over: Partial<StatementsSnapshotRow> = {}): StatementsSnapshotRow => ({
  id: 'snap-1',
  revision: 1,
  contentHash: 'a'.repeat(64),
  isDraft: true,
  createdAt: new Date('2026-12-03T00:00:00.000Z'),
  attestation: null,
  payload: payloadFor(preview),
  ...over,
})

// Rebuilds a PDF with its stream blocks in reverse order (xref rewritten),
// simulating pdfkit writing compressed streams in a different deflate
// completion order than the previous render of the same snapshot.
function permutedPdf(pdf: Buffer): Buffer {
  const text = pdf.toString('latin1')
  const xrefOffset = Number(/startxref\s+(\d+)/.exec(text)?.[1])
  const header = /^xref\n0 (\d+)\n/.exec(text.slice(xrefOffset))
  if (!header || !Number.isInteger(xrefOffset)) throw new Error('unrecognized PDF')
  const entries: { id: number; offset: number; lineStart: number }[] = []
  let cursor = xrefOffset + header[0].length
  for (let id = 0; id < Number(header[1]); id += 1) {
    const lineEnd = text.indexOf('\n', cursor)
    entries.push({ id, offset: Number(text.slice(cursor, cursor + 10)), lineStart: cursor })
    cursor = lineEnd + 1
  }
  const objects = entries.filter(entry => entry.id >= 1).sort((a, b) => a.offset - b.offset)
  const blocks = objects.map((entry, index) => ({
    id: entry.id,
    block: pdf.subarray(entry.offset, index + 1 < objects.length ? objects[index + 1].offset : xrefOffset),
  }))
  const isStream = (block: Buffer) => block.toString('latin1').includes('\nstream\n')
  const streams = blocks.filter(entry => isStream(entry.block)).reverse()
  let streamCursor = 0
  const reordered = blocks.map(entry => (isStream(entry.block) ? streams[streamCursor++] : entry))
  const prefixEnd = objects[0].offset
  const offsetById = new Map<number, number>()
  let length = prefixEnd
  for (const entry of reordered) {
    offsetById.set(entry.id, length)
    length += entry.block.length
  }
  const suffix = Buffer.from(pdf.subarray(xrefOffset))
  for (const entry of entries) {
    if (entry.id >= 1) suffix.write(String(offsetById.get(entry.id)).padStart(10, '0'), entry.lineStart - xrefOffset, 10, 'ascii')
  }
  return Buffer.concat([pdf.subarray(0, prefixEnd), ...reordered.map(entry => entry.block), suffix])
}

const DRAFT_TABS = ['Income Statement', 'Balance Sheet', 'Debt Schedule', 'Notes', 'Roll-forward', 'Bridge', 'Difference Attribution', 'Exceptions', 'Transactions']

describe('buildStatementsWorkbook — gate 11', () => {
  it('renders exactly the nine SDD tabs', () => {
    const workbook = XLSX.read(buildStatementsWorkbook(snapshot()), { type: 'buffer' })
    expect(workbook.SheetNames).toEqual(DRAFT_TABS)
  })

  it('is byte-identical for the same stored snapshot, forever', () => {
    const first = buildStatementsWorkbook(snapshot())
    const second = buildStatementsWorkbook(snapshot())
    expect(first.equals(second)).toBe(true)
    // "ledger edits" cannot touch a stored payload; a re-render is unchanged
    const third = buildStatementsWorkbook(snapshot({ revision: 1 }))
    expect(first.equals(third)).toBe(true)
  })

  // Pins moved at the R2 bucket split: these fixtures are built from the live
  // preview, so the workbook gains the zero ASSET_SALE_PROCEEDS Bridge row.
  // Stored payloads still render from their stored bucketTotals keys (no new
  // row), keeping pre-split snapshots byte-identical; PDF pins are unchanged.
  it('preserves the pre-suite 2026.1 workbook and PDF bytes', async () => {
    const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
    expect(hash(buildStatementsWorkbook(snapshot()))).toBe('ca5daf9406b02df877f347b933802a6ec59fcacb2e55c15b23c470e5251df632')
    expect(hash(await generateStatementsPdf(snapshot()))).toBe('7e4cd37c4a7c5427fc5812cf28df4998e641f3531dc30e92cfe48f9da9985fd1')
  })

  it('preserves the current 2026.2 workbook and PDF bytes', async () => {
    const withPrior = buildStatementsPreview({ ...engineInput, scope: { ...engineInput.scope, comparatives: ['PRIOR_YTD', 'PRIOR_FY'] },
      comparativeRows: [row('prior-rent', '2025-01-05', 180_000, cats.rent, 'prop-a')] })
    const record = snapshot({ payload: { ...payloadFor(withPrior), version: '2026.2', comparatives: withPrior.comparatives,
      varianceNotes: [{ lineKey: 'total:net-income', column: 'VARIANCE', text: 'January rent timing' }] } })
    const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
    expect(hash(buildStatementsWorkbook(record))).toBe('efe6fccf313d09fad38748318d0b70e76d37f289d7aef903653100c44d74e602')
    expect(hash(await generateStatementsPdf(record))).toBe('5b6e6d981fff4ea291705b44995c750aafdae45673ecd5b81ae70fbf6fac9f59')
  })

  it('renders a stored comparative column and its variance note only on the new payload', async () => {
    const withPrior = buildStatementsPreview({ ...engineInput, scope: { ...engineInput.scope, comparatives: ['PRIOR_YTD', 'PRIOR_FY'] },
      comparativeRows: [row('prior-rent', '2025-01-05', 180_000, cats.rent, 'prop-a')] })
    const record = snapshot({ payload: { ...payloadFor(withPrior), version: '2026.2', comparatives: withPrior.comparatives,
      varianceNotes: [{ lineKey: 'total:net-income', column: 'VARIANCE', text: 'January rent timing' }] } })
    const workbook = XLSX.read(buildStatementsWorkbook(record), { type: 'buffer' })
    expect(workbook.SheetNames).toContain('Comparative P&L')
    const rows = XLSX.utils.sheet_to_json<string[]>(workbook.Sheets.Notes, { header: 1 })
    expect(rows).toContainEqual(['Variance note — Net income (VARIANCE)', 'January rent timing'])
    expect((await generateStatementsPdf(record)).equals(await generateStatementsPdf(record))).toBe(true)
  })

  it('renders both lines of a partial match in Transactions instead of keying by transaction', () => {
    const partialPreview = buildStatementsPreview({
      ...engineInput,
      movementMatchesByLineId: new Map<string, MovementMatchInput>([
        ['draw-mar', { matchId: 'match-draw', kind: 'TRANSFER', matchedCents: -10_000, remainderCents: -10_000 }],
      ]),
    })
    const record = snapshot({ payload: payloadFor(partialPreview) })
    const workbook = XLSX.read(buildStatementsWorkbook(record), { type: 'buffer' })
    const txRows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets.Transactions, { header: 1, defval: '' })
    const drawRows = txRows.filter(entry => entry[0] === 'draw-mar')
    expect(drawRows).toHaveLength(2)
    expect(drawRows.map(entry => entry[3])).toEqual(['TRANSFER', 'UNCLASSIFIED'])
    expect(drawRows.map(entry => entry[8])).toEqual([-100, -100])
    const bridgeRows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets.Bridge, { header: 1, defval: '' })
    expect(bridgeRows.find(entry => entry[0] === 'UNCLASSIFIED')).toEqual(['UNCLASSIFIED', -100, 1])
    expect(bridgeRows.find(entry => entry[0] === 'TRANSFER')).toEqual(['TRANSFER', -100, 1])
  })

  it('shows prior unclassified gross beside the net only when a column carries it', () => {
    const withPrior = buildStatementsPreview({
      ...engineInput,
      scope: { ...engineInput.scope, comparatives: ['PRIOR_YTD', 'PRIOR_FY'] },
      comparativeRows: [
        row('prior-rem-out', '2025-01-05', -11_000, cats.rent),
        row('prior-rem-in', '2025-01-06', 11_000, cats.rent),
      ],
      movementMatchesByLineId: new Map<string, MovementMatchInput>([
        ['prior-rem-out', { matchId: 'prior-match', kind: 'TRANSFER', matchedCents: -10_000, remainderCents: -1_000 }],
        ['prior-rem-in', { matchId: 'prior-match', kind: 'TRANSFER', matchedCents: 10_000, remainderCents: 1_000 }],
      ]),
    })
    const record = snapshot({ payload: { ...payloadFor(withPrior), version: '2026.2', comparatives: withPrior.comparatives } })
    const workbook = XLSX.read(buildStatementsWorkbook(record), { type: 'buffer' })
    const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets['Comparative P&L'], { header: 1, defval: '' })
    const header = rows.find(entry => entry[0] === 'Column')
    expect(header).toContain('Unclassified gross')
    const priorRow = rows.find(entry => entry[0] === 'PRIOR_YTD' && entry[1] !== 'Coverage')
    expect(priorRow).toMatchObject({ 4: 0, 5: 2, 6: 20 })
    // CURRENT now carries line-derived fields: a true 0/0, shown as zeroes.
    const currentRow = rows.find(entry => entry[0] === 'CURRENT')
    expect(currentRow).toMatchObject({ 4: 0, 5: 0, 6: 0 })
  })

  it('leaves gross cells blank (never 0) for stored columns without gross fields', async () => {
    const withPrior = buildStatementsPreview({
      ...engineInput,
      scope: { ...engineInput.scope, comparatives: ['PRIOR_YTD', 'PRIOR_FY'] },
      comparativeRows: [
        row('prior-rem-out', '2025-01-05', -11_000, cats.rent),
        row('prior-rem-in', '2025-01-06', 11_000, cats.rent),
      ],
      movementMatchesByLineId: new Map<string, MovementMatchInput>([
        ['prior-rem-out', { matchId: 'prior-match', kind: 'TRANSFER', matchedCents: -10_000, remainderCents: -1_000 }],
        ['prior-rem-in', { matchId: 'prior-match', kind: 'TRANSFER', matchedCents: 10_000, remainderCents: 1_000 }],
      ]),
    })
    // Simulate a historical stored payload: CURRENT predates the gross fields.
    const legacyColumns = (withPrior.comparatives?.columns ?? []).map(column => {
      if (column.id !== 'CURRENT') return column
      const rest = { ...column }
      delete rest.unclassifiedCount
      delete rest.unclassifiedAbsCents
      return rest
    })
    const legacyRecord = snapshot({ payload: { ...payloadFor(withPrior), version: '2026.2',
      comparatives: { ...withPrior.comparatives, columns: legacyColumns } } })
    const workbook = XLSX.read(buildStatementsWorkbook(legacyRecord), { type: 'buffer' })
    const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets['Comparative P&L'], { header: 1, defval: '' })
    expect(rows.find(entry => entry[0] === 'Column')).toContain('Unclassified gross')
    expect(rows.find(entry => entry[0] === 'CURRENT')).toMatchObject({ 5: '', 6: '' })
    expect(rows.find(entry => entry[0] === 'PRIOR_YTD')).toMatchObject({ 5: 2, 6: 20 })
    // PDF likewise omits the segment for the field-less column: the same
    // payload with a true CURRENT 0/0 renders identical PDF bytes.
    const trueZeroRecord = snapshot({ payload: { ...payloadFor(withPrior), version: '2026.2', comparatives: withPrior.comparatives } })
    expect((await generateStatementsPdf(legacyRecord)).equals(await generateStatementsPdf(trueZeroRecord))).toBe(true)
  }, 30_000)

  it('changes with the payload and shows the equity tie in the workbook', () => {
    const changed = snapshot({ payload: payloadFor({ ...preview, grossActivityCents: preview.grossActivityCents + 100 }) })
    expect(buildStatementsWorkbook(snapshot()).equals(buildStatementsWorkbook(changed))).toBe(false)
    const workbook = XLSX.read(buildStatementsWorkbook(snapshot()), { type: 'buffer' })
    const balanceRows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets['Balance Sheet'], { header: 1 })
    const findRow = (label: string) => balanceRows.find(entry => entry[0] === label)
    expect(findRow('Net assets')).toBeDefined()
    expect(findRow('Unreconciled difference')).toBeDefined()
  })
})

describe('generateStatementsPdf — gate 11', () => {
  it('is byte-identical for the same stored snapshot', async () => {
    const first = await generateStatementsPdf(snapshot())
    const second = await generateStatementsPdf(snapshot())
    expect(first.equals(second)).toBe(true)
    expect(first.subarray(0, 5).toString()).toBe('%PDF-')
  }, 30_000)

  it('canonicalizes a permuted stream-block order back to the rendered bytes', async () => {
    const original = await generateStatementsPdf(snapshot())
    const permuted = permutedPdf(original)
    expect(permuted.equals(original)).toBe(false)
    expect(canonicalizePdfStreamOrder(permuted).equals(original)).toBe(true)
    expect(canonicalizePdfStreamOrder(original).equals(original)).toBe(true)
  }, 30_000)

  it('marks drafts differently from issued snapshots', async () => {
    const draft = await generateStatementsPdf(snapshot())
    const issued = await generateStatementsPdf(snapshot({
      isDraft: false,
      attestation: { name: 'Samuel', title: 'Owner', signedAt: '2026-12-04T00:00:00.000Z', statement: 'I certify that these statements are true and complete to the best of my knowledge.' },
    }))
    expect(draft.equals(issued)).toBe(false)
  }, 30_000)
})
