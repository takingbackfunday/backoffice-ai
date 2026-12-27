import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PreviewSummary } from './preview-summary'
import type { ReconciliationMeta } from './reconciliation-notices'
import { PREVIEW_NO_COMPARISON } from './import-outcome'
import type { FilePreviewMeta } from '@/types'

function summary(overrides: Partial<Parameters<typeof PreviewSummary>[0]> = {}) {
  return renderToStaticMarkup(
    <PreviewSummary
      previewLoading={false}
      isValid
      accountId="acc-1"
      totalRows={3}
      newCount={3}
      duplicateCount={0}
      skippedCount={0}
      previewError={null}
      reconciliations={[]}
      perFile={[]}
      parseErrors={[]}
      {...overrides}
    />,
  )
}

function perFile(count: number): FilePreviewMeta[] {
  return Array.from({ length: count }, (_, i) => ({
    filename: `file-${i + 1}.csv`,
    rowCount: 1,
  }))
}

const MATCHED: ReconciliationMeta = {
  filename: 'file-1.csv',
  expectedCredits: 100,
  expectedDebits: -40,
  actualCredits: 100,
  actualDebits: -40,
  creditsMatch: true,
  debitsMatch: true,
  matched: true,
}

const MISMATCHED: ReconciliationMeta = {
  ...MATCHED,
  filename: 'bad.csv',
  actualDebits: -30,
  debitsMatch: false,
  matched: false,
}

describe('PreviewSummary evidence honesty', () => {
  it('explains the missing comparison when the file declared no statement totals', () => {
    const html = summary()
    expect(html).toContain(PREVIEW_NO_COMPARISON)
    expect(html).not.toContain('Totals match the statement summary')
  })

  it('names the matching-totals check when the only file matched', () => {
    const html = summary({ reconciliations: [MATCHED], perFile: perFile(1) })
    expect(html).toContain('Totals match the statement summary')
    expect(html).not.toContain(PREVIEW_NO_COMPARISON)
  })

  it('states 1-of-3 coverage and drops the green tick when other files had no totals', () => {
    const html = summary({ reconciliations: [MATCHED], perFile: perFile(3) })
    expect(html).toContain('Totals match in 1 of 3 files.')
    expect(html).toContain('The rest had no totals to check.')
    expect(html).not.toContain('Totals match the statement summary')
    expect(html).not.toContain('all 3')
  })

  it('names the mismatching file in preview', () => {
    const html = summary({ reconciliations: [MISMATCHED], perFile: perFile(3) })
    expect(html).toContain('Totals differ in bad.csv.')
    expect(html).toContain('Only 1 of 3 files had totals to check.')
    expect(html).toContain('Parsed totals differ from the statement summary')
  })

  it('shows no evidence line before an account is chosen or the preview is valid', () => {
    expect(summary({ accountId: null })).not.toContain(PREVIEW_NO_COMPARISON)
    expect(summary({ isValid: false })).not.toContain(PREVIEW_NO_COMPARISON)
  })

  it('shows no evidence line when there are no rows to preview', () => {
    expect(summary({ totalRows: 0, newCount: 0 })).not.toContain(PREVIEW_NO_COMPARISON)
  })
})
