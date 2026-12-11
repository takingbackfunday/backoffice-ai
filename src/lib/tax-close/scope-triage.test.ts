import { describe, expect, it } from 'vitest'
import { triageCloseScope, type AccountScopeRow } from './scope-triage'

function account(overrides: Partial<AccountScopeRow>): AccountScopeRow {
  return {
    accountId: 'acct', name: 'Checking', type: 'CHECKING', currency: 'USD', rowCount: 0,
    totalInflowCents: 0, totalOutflowCents: 0, firstDate: null, lastDate: null, sampleDates: [],
    ...overrides,
  }
}

describe('triageCloseScope', () => {
  it('partitions a GMAS-shaped 26-account year into active / low / zero', () => {
    const active = [account({ accountId: 'main', name: 'BOA Business X9114', rowCount: 500,
      totalInflowCents: 25_339_726, firstDate: '2025-01-03', lastDate: '2025-12-20' })]
    const singles = ['5074', '5075', '5076', '5077', '5078', '9855', '9856', '9857', '9858', '9859']
      .map(suffix => account({ accountId: `wf-${suffix}`, name: `WF Credit X${suffix}`, rowCount: 1,
        totalInflowCents: 100, firstDate: '2025-03-01', lastDate: '2025-03-01', sampleDates: ['2025-03-01'] }))
    const zero = ['capone', 'intouch', 'amex'].map(id => account({ accountId: id, name: id }))
    const low = account({ accountId: 'low', name: 'Odd account', rowCount: 3,
      sampleDates: ['2025-01-01', '2025-02-01', '2025-03-01'] })
    const result = triageCloseScope([...active, ...singles, ...zero, low], [
      { workspaceId: 'biz', name: 'UNATTRIBUTED', type: 'BUSINESS', isActive: true, accountingRole: 'UNATTRIBUTED', rowCount: 722 },
      { workspaceId: 'test', name: 'Test rental (to-delete)', type: 'PROPERTY', isActive: true, accountingRole: 'STANDARD', rowCount: 0 },
    ], [
      { closeId: 'close-1', status: 'DRAFT', workspaceId: null, filingOwner: null,
        accountIds: ['main', 'wf-5074', 'capone'] },
    ], 2025)

    expect(result.active.map(entry => entry.accountId)).toEqual(['main'])
    expect(result.zeroActivity.map(entry => entry.accountId)).toEqual(['capone', 'intouch', 'amex'])
    expect(result.lowActivity).toHaveLength(11)
    expect(result.recommendedAccountIds).toEqual(['main'])
    // Both sequential WF runs flag as fixture clues; the 3-row account does not.
    expect(result.lowActivity.filter(entry => entry.looksLikeSequentialFixture)).toHaveLength(10)
    expect(result.lowActivity.find(entry => entry.accountId === 'low')).toMatchObject({
      looksLikeSequentialFixture: false, sampleDates: ['2025-01-01', '2025-02-01', '2025-03-01'],
    })
    expect(result.existingCloses[0]).toMatchObject({
      accountCount: 3, includedLowActivityAccountIds: ['wf-5074'],
      includedZeroActivityAccountIds: ['capone'], potentialPrunablePeriods: 24,
    })
    expect(result.workspaceClues).toEqual([
      { workspaceId: 'biz', name: 'UNATTRIBUTED', code: 'UNATTRIBUTED_WITH_ROWS', ledgerRows: 722 },
      { workspaceId: 'test', name: 'Test rental (to-delete)', code: 'TEST_NAME_CLUE', ledgerRows: 0 },
    ])
  })

  it('does not flag a run shorter than three sequential single-row accounts', () => {
    const result = triageCloseScope([
      account({ accountId: 'a', name: 'WF X5074', rowCount: 1, sampleDates: ['2025-01-01'] }),
      account({ accountId: 'b', name: 'WF X5075', rowCount: 1, sampleDates: ['2025-01-01'] }),
    ], [], [], 2025)
    expect(result.lowActivity.every(entry => !entry.looksLikeSequentialFixture)).toBe(true)
  })
})
