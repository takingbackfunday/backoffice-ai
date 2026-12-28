import { describe, expect, it } from 'vitest'
import {
  BASIS_UNAVAILABLE_LABEL,
  SOURCE_STATEMENT_ERASURE_WORDING,
  SOURCE_STATEMENT_RETENTION_NOTE,
  basisUnavailableLabel,
  canPassWithCompleteness,
  deriveCompleteness,
  type DeriveCompletenessInput,
} from './policy'

const completeInput: DeriveCompletenessInput = {
  sourceKind: 'csv',
  extractionVerified: true,
  inputCount: 3,
  counts: {
    inserted: 1, matchedExisting: 1, sourceOnly: 1,
    excluded: 0, locked: 0, unreadable: 0, rejected: 0, ambiguous: 0,
  },
}

describe('deriveCompleteness — server-parsed CSV only, no heuristic fallback', () => {
  it('is COMPLETE only for verified CSV extraction with full accounting', () => {
    expect(deriveCompleteness(completeInput)).toBe('COMPLETE')
  })

  it.each(['xlsx', 'pdf', 'excel', 'unknown', 'CSV'])('non-server-CSV source %j is UNKNOWN', (sourceKind) => {
    expect(deriveCompleteness({ ...completeInput, sourceKind })).toBe('UNKNOWN')
  })

  it('unverified extraction is UNKNOWN even when counts look clean', () => {
    expect(deriveCompleteness({ ...completeInput, extractionVerified: false })).toBe('UNKNOWN')
  })

  it('an unknown (null) count is UNKNOWN, never treated as zero', () => {
    const input = { ...completeInput, counts: { ...completeInput.counts, locked: null } }
    expect(deriveCompleteness(input)).toBe('UNKNOWN')
  })

  it.each(['inserted', 'matchedExisting', 'sourceOnly', 'excluded', 'locked', 'unreadable', 'rejected', 'ambiguous'] as const)(
    'a null %s count cannot be COMPLETE',
    (key) => {
      const input = { ...completeInput, counts: { ...completeInput.counts, [key]: null } }
      expect(deriveCompleteness(input)).not.toBe('COMPLETE')
    },
  )

  it('any disqualifying outcome is INCOMPLETE, never COMPLETE', () => {
    for (const key of ['excluded', 'locked', 'unreadable', 'rejected', 'ambiguous'] as const) {
      const input = {
        ...completeInput,
        counts: { ...completeInput.counts, [key]: 1, inserted: completeInput.counts.inserted! - 1 },
      }
      expect(deriveCompleteness(input)).toBe('INCOMPLETE')
    }
  })

  it('counts that do not sum to inputCount are inconsistent evidence: UNKNOWN', () => {
    const input = { ...completeInput, inputCount: 4 }
    expect(deriveCompleteness(input)).toBe('UNKNOWN')
  })

  it('negative or non-integer counts are UNKNOWN', () => {
    expect(deriveCompleteness({ ...completeInput, counts: { ...completeInput.counts, inserted: -1 } })).toBe('UNKNOWN')
    expect(deriveCompleteness({ ...completeInput, inputCount: -1 })).toBe('UNKNOWN')
  })

  it('a verified empty statement cannot pass: INCOMPLETE', () => {
    const input: DeriveCompletenessInput = {
      sourceKind: 'csv', extractionVerified: true, inputCount: 0,
      counts: { inserted: 0, matchedExisting: 0, sourceOnly: 0, excluded: 0, locked: 0, unreadable: 0, rejected: 0, ambiguous: 0 },
    }
    expect(deriveCompleteness(input)).toBe('INCOMPLETE')
  })
})

describe('pass eligibility and Basis unavailable label', () => {
  it('only COMPLETE can pass', () => {
    expect(canPassWithCompleteness('COMPLETE')).toBe(true)
    expect(canPassWithCompleteness('INCOMPLETE')).toBe(false)
    expect(canPassWithCompleteness('UNKNOWN')).toBe(false)
  })

  it('unknown means exactly "Basis unavailable"', () => {
    expect(BASIS_UNAVAILABLE_LABEL).toBe('Basis unavailable')
    expect(basisUnavailableLabel('UNKNOWN')).toBe('Basis unavailable')
    expect(basisUnavailableLabel('INCOMPLETE')).toBe('Basis unavailable')
    expect(basisUnavailableLabel('COMPLETE')).toBeNull()
  })
})

describe('retention and erasure policy wording', () => {
  it('states the approved erasure wording including earlier versions', () => {
    expect(SOURCE_STATEMENT_ERASURE_WORDING).toBe(
      'Deleting a transaction keeps the uploaded evidence for comparison. ' +
      'Approved owner erasure removes all automatic-check evidence for that owner, including earlier versions.',
    )
  })

  it('documents retention with the account, no filename/raw file, and provider-cycle backups', () => {
    expect(SOURCE_STATEMENT_RETENTION_NOTE).toContain('retained while the bank account is active')
    expect(SOURCE_STATEMENT_RETENTION_NOTE).toContain('No filename or raw file is stored')
    expect(SOURCE_STATEMENT_RETENTION_NOTE).toContain('including superseded versions')
    expect(SOURCE_STATEMENT_RETENTION_NOTE).toContain('backups expire on the provider cycle and are never rewritten')
  })
})
