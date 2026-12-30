import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { UploadState } from '@/types'
import type { UploadChecks } from '@/lib/source-statements/check'
import { ImportSummary } from './import-summary'
import type { ImportInputKind } from './import-outcome'

const AS_OF = '2026-12-28T10:15:00.000Z'

function receipt(overrides: Partial<NonNullable<UploadState['lastImport']>> = {}): NonNullable<UploadState['lastImport']> {
  return {
    imported: 24,
    skipped: 0,
    unreadable: 0,
    jobIds: [],
    fileCount: 1,
    perFile: [{ filename: 'sheet.xlsx', imported: 24, duplicates: 0, excluded: 0, locked: 0, unreadable: 0 }],
    ...overrides,
  }
}

function render(opts: {
  receipt?: NonNullable<UploadState['lastImport']>
  checks?: UploadChecks
  inputKinds?: ImportInputKind[]
}) {
  return renderToStaticMarkup(
    <ImportSummary
      receipt={opts.receipt ?? receipt()}
      checks={opts.checks ?? { kind: 'unavailable', asOf: AS_OF }}
      navigate={vi.fn()}
      inputKinds={opts.inputKinds ?? ['excel']}
    />,
  )
}

describe('ImportSummary uncaptured vs bank-checked completion', () => {
  it('distinguishes a successful Excel import from an unavailable bank check and gives recovery', () => {
    const html = render({})
    expect(html).toContain('Bank check unavailable')
    expect(html).toContain('Your import is complete.')
    expect(html).toContain('Excel sheets import as transactions only')
    expect(html).toContain('To check the entries yourself, open Transactions.')
    expect(html).toContain('Open Transactions')
    expect(html).not.toContain('Bank check passed')
    expect(html.toLowerCase()).not.toContain('bank-reconciled')
  })

  it('states zero added for an all-duplicate PDF import without claiming entries were added', () => {
    const html = render({
      receipt: receipt({ imported: 0, duplicates: 3, perFile: [{ filename: 's.pdf', imported: 0, duplicates: 3, excluded: 0, locked: 0, unreadable: 0 }] }),
      inputKinds: ['pdf'],
    })
    expect(html).toContain('No new entries were added. Duplicate entries were skipped.')
    expect(html).not.toContain('Your import is complete')
    expect(html).not.toContain('Entries added')
    expect(html).not.toContain('Open Transactions')
    expect(html).not.toContain('next time')
  })

  it('keeps declared-totals mismatch warnings visible alongside the uncaptured bank-check explanation', () => {
    const html = render({
      receipt: receipt({
        reconciliations: [{ filename: 'sheet.xlsx', expectedCredits: 10, expectedDebits: -5, actualCredits: 8, actualDebits: -5, creditsMatch: false, debitsMatch: true, matched: false }],
      }),
    })
    expect(html).toContain('Totals differ in sheet.xlsx')
    expect(html).toContain('Parsed totals differ from the statement summary')
    expect(html).toContain('Bank check unavailable')
  })

  it('gives clear recovery when a captured import succeeded but the bank check failed', () => {
    const html = render({
      receipt: receipt({ perFile: [{ filename: 'statement.csv', imported: 24, duplicates: 0, excluded: 0, locked: 0, unreadable: 0, sourceBatchId: 'sb-1' }] }),
      checks: { kind: 'failed', asOf: AS_OF },
    })
    expect(html).toContain('Bank check failed')
    expect(html).toContain('Your import is complete. The check could not finish.')
    expect(html).toContain('Open Transactions')
    expect(html).not.toContain('Your import is complete. This upload has no saved CSV statement')
  })
})
