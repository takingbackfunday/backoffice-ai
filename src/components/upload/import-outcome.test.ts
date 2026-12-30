import { describe, expect, it } from 'vitest'
import type { ReconciliationMeta } from './reconciliation-notices'
import {
  IMPORT_OUTCOME_NO_COMPARISON,
  IMPORT_OUTCOME_NOTHING_ADDED,
  IMPORT_OUTCOME_NOTHING_NEW,
  classifyImportEvidence,
  committedOutcomeMessage,
  importOutcomeMessage,
  previewEvidenceMessage,
  uncapturedCheckDetail,
  zeroImportedMessage,
} from './import-outcome'

function meta(overrides: Partial<ReconciliationMeta>): ReconciliationMeta {
  return {
    filename: 'statement.csv',
    expectedCredits: 100,
    expectedDebits: -40,
    actualCredits: 100,
    actualDebits: -40,
    creditsMatch: true,
    debitsMatch: true,
    matched: true,
    ...overrides,
  }
}

const MATCHED = meta({})
const MATCHED_B = meta({ filename: 'other.csv' })
const MISMATCHED = meta({ matched: false, debitsMatch: false, actualDebits: -30 })
const MISMATCHED_B = meta({ filename: 'bad.csv', matched: false, creditsMatch: false, actualCredits: 90 })

describe('classifyImportEvidence', () => {
  it('records how many files were checked out of how many were uploaded', () => {
    expect(classifyImportEvidence([MATCHED], 3)).toEqual({
      kind: 'statement_totals_matched',
      matched: [MATCHED],
      checked: 1,
      totalFiles: 3,
    })
    expect(classifyImportEvidence([], 3)).toEqual({ kind: 'no_bank_comparison', checked: 0, totalFiles: 3 })
    expect(classifyImportEvidence(undefined)).toEqual({ kind: 'no_bank_comparison', checked: 0, totalFiles: 0 })
  })

  it('treats any differing file as a mismatch, even if another file matched', () => {
    const evidence = classifyImportEvidence([MATCHED, MISMATCHED], 2)
    expect(evidence.kind).toBe('statement_totals_mismatch')
  })
})

describe('importOutcomeMessage (short copy)', () => {
  it('explains no check was done when no file declared totals', () => {
    const message = importOutcomeMessage(classifyImportEvidence(undefined, 2))
    expect(message).toBe(IMPORT_OUTCOME_NO_COMPARISON)
    expect(message).toBe('Entries added. No bank check was done. No statement lines are saved for this import.')
    expect(message).not.toContain('bank-reconciled')
  })

  it('claims “all files” only when every uploaded file was checked', () => {
    expect(importOutcomeMessage(classifyImportEvidence([MATCHED], 1)))
      .toBe('Totals match in this file. That does not prove each line is right.')
    expect(importOutcomeMessage(classifyImportEvidence([MATCHED, MATCHED_B], 2)))
      .toBe('Totals match in all 2 files. That does not prove each line is right.')
  })

  it('states checked-vs-total for partial coverage instead of implying all matched', () => {
    const message = importOutcomeMessage(classifyImportEvidence([MATCHED], 3))
    expect(message).toContain('Totals match in 1 of 3 files.')
    expect(message).toContain('The rest had no totals to check.')
    expect(message).not.toContain('all 3 files')
  })

  it('does not claim “all” when the total file count is unknown', () => {
    const message = importOutcomeMessage(classifyImportEvidence([MATCHED]))
    expect(message).toContain('Totals match in the files checked.')
    expect(message).not.toContain('all')
  })

  it('names mismatching files and gives the checked count', () => {
    const message = importOutcomeMessage(classifyImportEvidence([MISMATCHED, MISMATCHED_B], 4))
    expect(message).toContain('Totals differ in statement.csv, bad.csv.')
    expect(message).toContain('Check the entries against your statement.')
    expect(message).toContain('Only 2 of 4 files had totals to check.')
    expect(message).not.toContain('bank-reconciled')
  })
})

describe('previewEvidenceMessage', () => {
  it('uses future-tense, short copy for the no-evidence preview line', () => {
    expect(previewEvidenceMessage(classifyImportEvidence([], 1)))
      .toBe('This file has no statement totals to compare.')
  })

  it('states partial coverage in preview too', () => {
    expect(previewEvidenceMessage(classifyImportEvidence([MATCHED], 3)))
      .toContain('Totals match in 1 of 3 files.')
  })
})

describe('zero imported entries (preview vs committed)', () => {
  it('says nothing was added, and why for duplicates', () => {
    expect(zeroImportedMessage(0)).toBe(IMPORT_OUTCOME_NOTHING_ADDED)
    expect(zeroImportedMessage(undefined)).toBe(IMPORT_OUTCOME_NOTHING_ADDED)
    expect(zeroImportedMessage(5)).toBe(IMPORT_OUTCOME_NOTHING_NEW)
  })

  it('does not repeat a preview check as a committed outcome when zero were imported', () => {
    const evidence = classifyImportEvidence([MATCHED], 1)
    const message = committedOutcomeMessage({ imported: 0, duplicates: 2, evidence })
    expect(message).toBe(IMPORT_OUTCOME_NOTHING_NEW)
    expect(message).not.toContain('Totals match')
    expect(message).not.toContain('Entries added')
  })

  it('uses the evidence outcome only when entries were actually added', () => {
    const evidence = classifyImportEvidence([MATCHED], 1)
    expect(committedOutcomeMessage({ imported: 3, evidence }))
      .toBe('Totals match in this file. That does not prove each line is right.')
  })
})

describe('uncapturedCheckDetail', () => {
  it('separates a completed Excel import from the unavailable bank check and gives recovery', () => {
    const detail = uncapturedCheckDetail({ imported: 24, inputKinds: ['excel'] })
    expect(detail.importStatus).toBe('Your import is complete. No statement lines were saved for the automatic bank check.')
    expect(detail.reason).toContain('Excel sheets')
    expect(detail.recovery).toContain('open Transactions')
    expect(detail.recovery).toContain('CSV export on its own')
    expect(detail.reason + detail.recovery).not.toContain('bank-reconciled')
  })

  it('explains PDF and converted bank download inputs without implying failure', () => {
    const detail = uncapturedCheckDetail({ imported: 5, inputKinds: ['pdf', 'bank'] })
    expect(detail.importStatus).toContain('Your import is complete.')
    expect(detail.reason).toContain('PDF files')
    expect(detail.reason).toContain('Converted bank downloads')
  })

  it('never claims entries were added when zero were imported', () => {
    const dup = uncapturedCheckDetail({ imported: 0, duplicates: 3, inputKinds: ['excel'] })
    expect(dup.importStatus).toContain(IMPORT_OUTCOME_NOTHING_NEW)
    expect(dup.importStatus).not.toContain('Your import is complete')
    const none = uncapturedCheckDetail({ imported: 0, inputKinds: [] })
    expect(none.importStatus).toContain(IMPORT_OUTCOME_NOTHING_ADDED)
    expect(none.reason).toContain('Only direct CSV uploads')
  })
})

describe('copy length', () => {
  it('keeps every new upload outcome message to short sentences', () => {
    const messages = [
      importOutcomeMessage(classifyImportEvidence(undefined, 1)),
      importOutcomeMessage(classifyImportEvidence([MATCHED], 1)),
      importOutcomeMessage(classifyImportEvidence([MATCHED], 3)),
      importOutcomeMessage(classifyImportEvidence([MISMATCHED], 3)),
      previewEvidenceMessage(classifyImportEvidence([], 1)),
      zeroImportedMessage(1),
      zeroImportedMessage(0),
    ]
    for (const message of messages) {
      for (const sentence of message.split('. ')) {
        expect(sentence.split(' ').length).toBeLessThanOrEqual(12)
      }
    }
  })
})
