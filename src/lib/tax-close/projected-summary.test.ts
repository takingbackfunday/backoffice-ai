import { describe, expect, it } from 'vitest'
import { buildProjectedSummary } from './projected-summary'

const line = (transactionId: string, amountCents: number, treatment: 'rent_income' | 'expense' | 'excluded') =>
  ({ sourceFingerprint: [transactionId], line: { amountCents, treatment } })

describe('buildProjectedSummary', () => {
  it('counts ready-now vs sentinel-unlocked rows distinctly per transaction and projects cents from pass 2 only', () => {
    const pass1 = {
      selected: [line('ready', 100_00, 'rent_income')],
      exceptions: [
        { transactionId: 'locked-by-owner', reason: 'MISSING_FILING_OWNER' },
        { transactionId: 'no-project', reason: 'PROJECT_ATTRIBUTION' },
        { transactionId: 'guarded', reason: 'GUARDRAIL' },
      ],
    }
    const pass2 = {
      selected: [
        line('ready', 100_00, 'rent_income'),
        line('locked-by-owner', -40_00, 'expense'),
        line('locked-by-owner', -10_00, 'excluded'),
      ],
      exceptions: [
        { transactionId: 'no-project', reason: 'PROJECT_ATTRIBUTION' },
        { transactionId: 'guarded', reason: 'GUARDRAIL' },
        { transactionId: 'guarded', reason: 'GUARDRAIL' },
      ],
    }
    const summary = buildProjectedSummary(pass1, pass2)
    expect(summary).toEqual({
      confirmed: false,
      disclaimer: 'Projected from current ledger categories; not confirmed allocations or filing figures.',
      projectedRentIncomeCents: 100_00,
      projectedExpenseCents: 40_00,
      projectedExcludedCents: -10_00,
      readyToAllocateNowCount: 1,
      unlockableWithFilingOwnerCount: 1,
      blockedByUnattributedProjectCount: 1,
      blockedByGuardrailCount: 1,
    })
  })

  it('never goes negative when the real owner already unlocks everything', () => {
    const pass = { selected: [line('a', 500, 'rent_income')], exceptions: [] }
    const summary = buildProjectedSummary(pass, pass)
    expect(summary.unlockableWithFilingOwnerCount).toBe(0)
    expect(summary.readyToAllocateNowCount).toBe(1)
  })
})
