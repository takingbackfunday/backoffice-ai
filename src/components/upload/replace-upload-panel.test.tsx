import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ReplaceUploadPanel } from './replace-upload-panel'
import type { ReplacementCandidate, SourceScopeMeta } from '@/types'
import type { SourceStatementReasonCode } from '@/lib/source-statements/policy'

const SCOPE: SourceScopeMeta = {
  basis: 'DECLARED_PERIOD',
  from: '2026-12-01',
  to: '2026-12-31',
  rowCount: 3,
  currency: 'USD',
}

const CANDIDATES: ReplacementCandidate[] = [
  {
    batchId: 'batch-new',
    createdAt: '2026-12-20T10:00:00.000Z',
    basis: 'DECLARED_PERIOD',
    from: '2026-12-01',
    to: '2026-12-31',
    inputCount: 5,
    insertedCount: 5,
    matchedExistingCount: 0,
    sourceOnlyCount: 0,
    completeness: 'COMPLETE',
    currency: 'USD',
  },
  {
    batchId: 'batch-old',
    createdAt: '2026-12-18T10:00:00.000Z',
    basis: 'DECLARED_PERIOD',
    from: '2026-12-01',
    to: '2026-12-31',
    inputCount: 4,
    insertedCount: 4,
    matchedExistingCount: 0,
    sourceOnlyCount: 0,
    completeness: 'COMPLETE',
    currency: 'USD',
  },
]

function render(overrides: {
  sourceScope?: SourceScopeMeta
  candidates?: ReplacementCandidate[]
  replaceMode?: boolean
  selectedBatchId?: string
  reasonCode?: SourceStatementReasonCode | ''
  disabled?: boolean
} = {}) {
  return renderToStaticMarkup(
    <ReplaceUploadPanel
      sourceScope={'sourceScope' in overrides ? overrides.sourceScope : SCOPE}
      candidates={overrides.candidates ?? CANDIDATES}
      replaceMode={overrides.replaceMode ?? false}
      selectedBatchId={overrides.selectedBatchId ?? ''}
      reasonCode={overrides.reasonCode ?? ''}
      disabled={overrides.disabled ?? false}
      onToggle={vi.fn()}
      onSelectedBatchChange={vi.fn()}
      onReasonCodeChange={vi.fn()}
      onSubmit={vi.fn()}
    />,
  )
}

describe('ReplaceUploadPanel', () => {
  it('renders nothing without eligible candidates or a scope', () => {
    expect(render({ candidates: [] })).toBe('')
    expect(render({ sourceScope: undefined })).toBe('')
  })

  it('is explicit opt-in only: the toggle starts off and no replacement controls show', () => {
    const html = render()
    expect(html).toContain('Replace earlier upload')
    expect(html).toContain('type="checkbox"')
    expect(html).not.toContain('checked')
    expect(html).not.toContain('Select a reason')
    expect(html).not.toContain('Replace earlier upload (0 ledger changes)')
  })

  it('shows the earlier vs new comparison, reason choices and the 0-ledger-change label when on', () => {
    const html = render({ replaceMode: true, selectedBatchId: 'batch-new' })
    expect(html).toContain('checked')
    expect(html).toContain('Earlier upload')
    expect(html).toContain('New file')
    expect(html).toContain('Scope: 2026-12-01 to 2026-12-31')
    expect(html).toContain('Basis: Declared statement period')
    expect(html).toContain('Currency: USD')
    expect(html).toContain('Rows: 5')
    expect(html).toContain('Rows: 3')
    expect(html).toContain('0 ledger changes — replaces saved bank statement evidence only; existing entries stay untouched.')
    expect(html).toContain('Select a reason…')
    expect(html).toContain('value="WRONG_MAPPING"')
    expect(html).toContain('Wrong column mapping')
    expect(html).toContain('value="CORRECTED_FILE"')
    expect(html).toContain('Corrected bank file')
    expect(html).toContain('Replace earlier upload (0 ledger changes)')
  })

  it('keeps the submit disabled until a candidate and a reason are selected', () => {
    const noReason = render({ replaceMode: true, selectedBatchId: 'batch-new', reasonCode: '' })
    expect(noReason).toContain('data-testid="replace-upload-submit-btn"')
    expect(noReason).toContain('disabled=""')

    const noCandidate = render({ replaceMode: true, selectedBatchId: '', reasonCode: 'WRONG_MAPPING' })
    expect(noCandidate).toContain('disabled=""')

    const ready = render({ replaceMode: true, selectedBatchId: 'batch-new', reasonCode: 'WRONG_MAPPING' })
    expect(ready).toContain('Replace earlier upload (0 ledger changes)')
    expect(ready).not.toContain('disabled=""')
  })

  it('lets the owner pick among multiple earlier uploads but not when there is only one', () => {
    const multi = render({ replaceMode: true, selectedBatchId: 'batch-new' })
    expect(multi).toContain('Earlier upload to replace')
    expect(multi).toContain('value="batch-new"')
    expect(multi).toContain('value="batch-old"')
    expect(multi).toContain('2026-12-01 to 2026-12-31 · 5 rows · 2026-12-20')
    expect(multi).toContain('2026-12-01 to 2026-12-31 · 4 rows · 2026-12-18')

    const single = render({ replaceMode: true, selectedBatchId: 'batch-new', candidates: [CANDIDATES[0]] })
    expect(single).not.toContain('Earlier upload to replace')
    expect(single).toContain('Earlier upload')
  })

  it('labels an observed-span scope as observed rows', () => {
    const html = render({
      replaceMode: true,
      selectedBatchId: 'batch-new',
      sourceScope: { basis: 'OBSERVED_SPAN', from: '2026-12-10', to: '2026-12-15', rowCount: 2, currency: 'EUR' },
      candidates: [{
        ...CANDIDATES[0],
        basis: 'OBSERVED_SPAN',
        from: '2026-12-10',
        to: '2026-12-15',
        currency: 'EUR',
      }],
    })
    expect(html).toContain('Basis: Observed rows')
    expect(html).toContain('Currency: EUR')
  })
})
