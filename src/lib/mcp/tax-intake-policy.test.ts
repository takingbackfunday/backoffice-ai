import { describe, expect, it } from 'vitest'
import { detectIntakeFollowUpClues, intakeQuestions, type IntakeObservations } from './tax-intake-policy'

function observations(overrides: Partial<IntakeObservations> = {}): IntakeObservations {
  return {
    dateFrom: '2025-01-01', dateTo: '2025-12-31', accountsTruncated: false, projectsTruncated: false,
    accounts: [{ id: 'a1', name: 'Checking', type: 'CHECKING', currency: 'USD', ledgerRows: 100 }],
    projects: [{ id: 'p1', name: 'Maple House', type: 'PROPERTY', isActive: true, ledgerRows: 50,
      accountingRole: 'STANDARD', propertyLocation: { city: 'Austin', state: 'TX', country: 'US' } }],
    ...overrides,
  }
}

describe('intakeQuestions', () => {
  it('keeps every prompt a single short question (<= 220 chars) and caps nextQuestions at 2', () => {
    const { questions, nextQuestions } = intakeQuestions(null, null)
    expect(questions).toHaveLength(11)
    for (const question of questions) {
      expect(question.question.length).toBeLessThanOrEqual(220)
      expect(question.question.endsWith('?')).toBe(true)
    }
    expect(nextQuestions).toHaveLength(2)
    expect(nextQuestions.map(question => question.dimension)).toEqual(['filing_scope', 'activities'])
  })
})

describe('detectIntakeFollowUpClues', () => {
  it('triggers the Puerto Rico clue from account names without inferring a filing duty', () => {
    const followUps = detectIntakeFollowUpClues(observations({
      accounts: [{ id: 'a1', name: 'Banco PR X9982', type: 'CHECKING', currency: 'USD', ledgerRows: 3 }],
    }))
    expect(followUps).toHaveLength(1)
    expect(followUps[0]).toMatchObject({ code: 'PUERTO_RICO_FOOTPRINT' })
    expect(followUps[0].clue).toContain('Banco PR X9982')
    expect(followUps[0].prompt).toContain('Should your CPA also review Puerto Rico')
  })

  it('triggers the Puerto Rico clue from a PR property state', () => {
    const followUps = detectIntakeFollowUpClues(observations({
      projects: [{ id: 'p1', name: 'San Juan House', type: 'PROPERTY', isActive: true, ledgerRows: 10,
        accountingRole: 'STANDARD', propertyLocation: { city: 'San Juan', state: 'PR', country: 'US' } }],
    }))
    expect(followUps.map(followUp => followUp.code)).toEqual(['PUERTO_RICO_FOOTPRINT'])
  })

  it('triggers the unattributed-share clue only above 25% of sampled project rows', () => {
    const high = detectIntakeFollowUpClues(observations({
      projects: [
        { id: 'p1', name: 'Maple House', type: 'PROPERTY', isActive: true, ledgerRows: 10,
          accountingRole: 'STANDARD', propertyLocation: null },
        { id: 'p2', name: 'UNATTRIBUTED', type: 'BUSINESS', isActive: true, ledgerRows: 40,
          accountingRole: 'UNATTRIBUTED', propertyLocation: null },
      ],
    }))
    expect(high.map(followUp => followUp.code)).toEqual(['HIGH_UNATTRIBUTED_SHARE'])

    const low = detectIntakeFollowUpClues(observations({
      projects: [
        { id: 'p1', name: 'Maple House', type: 'PROPERTY', isActive: true, ledgerRows: 90,
          accountingRole: 'STANDARD', propertyLocation: null },
        { id: 'p2', name: 'UNATTRIBUTED', type: 'BUSINESS', isActive: true, ledgerRows: 10,
          accountingRole: 'UNATTRIBUTED', propertyLocation: null },
      ],
    }))
    expect(low).toEqual([])
  })

  it('returns no follow-ups for a quiet owner-level picture', () => {
    expect(detectIntakeFollowUpClues(observations())).toEqual([])
  })
})
