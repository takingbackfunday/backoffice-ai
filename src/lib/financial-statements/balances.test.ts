import { describe, expect, it } from 'vitest'
import {
  activityBetween, anchorsFromStatementPeriods, balanceAt, detectAnchorConflicts,
  isEnteredStatementPeriod, monthEnd, nearestAnchor, previousMonthEnd, priorYearToDateRange,
  rollForwardChecks, daysBetween,
} from './balances'
import { AccountAnchorInput, ActivityRow, StatementPeriodInput } from './types'

const anchor = (over: Partial<AccountAnchorInput> = {}): AccountAnchorInput => ({
  id: 'anchor-1', accountId: 'card', date: '2026-03-18', balanceCents: -225_000,
  source: 'STATEMENT', evidence: 'Card statement closing 2026-03-18', ...over,
})

const activity = (over: Partial<ActivityRow> = {}): ActivityRow => ({
  transactionId: 'tx-1', accountId: 'card', date: '2026-03-20', amountCents: 25_000, ...over,
})

describe('date helpers', () => {
  it('find month ends across year and leap boundaries', () => {
    expect(monthEnd('2026-02-10')).toBe('2026-02-28')
    expect(monthEnd('2024-02-10')).toBe('2024-02-29')
    expect(monthEnd('2026-12-01')).toBe('2026-12-31')
    expect(previousMonthEnd('2026-01-15')).toBe('2025-12-31')
  })

  it('is Feb-29 safe for the prior YTD range', () => {
    expect(priorYearToDateRange('2024-02-29')).toEqual({ from: '2023-01-01', to: '2023-02-28' })
    expect(priorYearToDateRange('2026-11-30')).toEqual({ from: '2025-01-01', to: '2025-11-30' })
  })
})

describe('activityBetween — (from, to] semantics', () => {
  it('excludes the anchor day itself and includes the target day', () => {
    const rows = [activity({ date: '2026-03-18' }), activity({ date: '2026-03-19', amountCents: -5_000 }), activity({ date: '2026-03-20' })]
    const result = activityBetween(rows, '2026-03-18', '2026-03-20')
    expect(result.totalCents).toBe(20_000)
    expect(result.count).toBe(2)
  })
})

describe('balanceAt — anchors rolled exactly (gate 9)', () => {
  it('rolls a card cycle closing on the 18th to the exact month-end balance', () => {
    const anchors = [
      anchor(),
      anchor({ id: 'anchor-2', date: '2026-03-31', balanceCents: -200_000 }),
    ]
    const rows = [activity()] // +250.00 payment on the 20th
    const atMonthEnd = balanceAt('card', '2026-03-31', anchors, rows)
    expect(atMonthEnd.balanceCents).toBe(-200_000)
    // prefer the anchor at the target date on a tie — same value here; check provenance
    expect(atMonthEnd.provenance.anchorDate).toBe('2026-03-31')
    const atNineteenth = balanceAt('card', '2026-03-19', anchors, rows)
    expect(atNineteenth.balanceCents).toBe(-225_000)
    expect(atNineteenth.provenance.anchorDate).toBe('2026-03-18')
  })

  it('rolls backwards when the nearest anchor lies after the target date', () => {
    const rows = [activity({ date: '2026-03-17', amountCents: -5_000 })] // spent after the target, before the anchor
    const result = balanceAt('card', '2026-03-15', [anchor()], rows)
    expect(result.balanceCents).toBe(-220_000) // anchor − activity(D, a]
    expect(result.provenance.rowsRolled).toBe(1)
  })

  it('prefers an anchor at or before the date on a tie', () => {
    const anchors = [
      anchor({ id: 'before', date: '2026-03-28', balanceCents: 100_000 }),
      anchor({ id: 'after', date: '2026-04-03', balanceCents: 300_000 }), // 3 days after Apr 1, 3 days before Mar 28
    ]
    const picked = nearestAnchor(anchors, 'card', '2026-03-31')
    expect(picked?.id).toBe('before')
  })

  it('reports noAnchor provenance instead of inventing a balance', () => {
    const result = balanceAt('card', '2026-03-31', [], [activity()])
    expect(result.balanceCents).toBe(25_000)
    expect(result.provenance.noAnchor).toBe(true)
  })
})

describe('statement periods as anchors', () => {
  const entered: StatementPeriodInput = {
    accountId: 'checking', period: '2026-03', openingBalanceCents: 1_000_000, closingBalanceCents: 1_100_000,
    status: 'reconciled', sourceEvidence: 'March statement p.1', statementActivityCents: 100_000, lineCount: 3,
  }

  it('reads an entered period through as opening and closing anchors with no copying', () => {
    expect(isEnteredStatementPeriod(entered)).toBe(true)
    const anchors = anchorsFromStatementPeriods([entered])
    expect(anchors).toHaveLength(2)
    expect(anchors[0]).toMatchObject({ date: '2026-02-28', balanceCents: 1_000_000, source: 'STATEMENT', periodStatus: 'reconciled' })
    expect(anchors[1]).toMatchObject({ date: '2026-03-31', balanceCents: 1_100_000 })
  })

  it('treats a blank period as not entered', () => {
    expect(isEnteredStatementPeriod({
      sourceEvidence: '  ', statementActivityCents: 0, openingBalanceCents: 0, closingBalanceCents: 0, lineCount: 0,
    })).toBe(false)
    expect(anchorsFromStatementPeriods([{
      ...entered, sourceEvidence: null, statementActivityCents: 0, openingBalanceCents: 0, closingBalanceCents: 0, lineCount: 0,
    }])).toEqual([])
  })
})

describe('anchor conflicts', () => {
  it('finds two anchors on the same day with different values', () => {
    const conflicts = detectAnchorConflicts([
      anchor({ id: 'a', balanceCents: -200_000 }),
      anchor({ id: 'b', balanceCents: -225_000 }),
      anchor({ id: 'c', accountId: 'checking', date: '2026-03-18', balanceCents: 5 }),
    ])
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]).toMatchObject({ accountId: 'card', date: '2026-03-18', balancesCents: [-225_000, -200_000] })
  })
})

describe('roll-forward ties (gate 9)', () => {
  const openingAnchor = anchor({ id: 'o', date: '2025-12-31', balanceCents: -200_000 })
  const cycleAnchor = anchor({ id: 'c', date: '2026-03-18', balanceCents: -225_000 })
  const closingAnchor = anchor({ id: 'z', date: '2026-06-30', balanceCents: -200_000 })
  const payment = activity({ transactionId: 'payment', date: '2026-03-20', amountCents: 25_000 })
  const purchase = activity({ transactionId: 'purchase', date: '2026-03-05', amountCents: -25_000 })

  it('ties when every row in the window is present', () => {
    const checks = rollForwardChecks([openingAnchor, cycleAnchor, closingAnchor], [purchase, payment], '2025-11-16', '2026-08-14')
    expect(checks).toHaveLength(2)
    expect(checks.every(check => check.ties)).toBe(true)
  })

  it('reports a break of exactly the missing row amount', () => {
    const checks = rollForwardChecks([openingAnchor, cycleAnchor, closingAnchor], [purchase], '2025-11-16', '2026-08-14')
    const broken = checks.find(check => !check.ties)
    expect(broken).toBeDefined()
    expect(broken?.differenceCents).toBe(25_000)
    expect(broken?.activityCents).toBe(0)
  })

  it('hints at the wrong amount sign when the difference is about twice the activity', () => {
    const signCheck = rollForwardChecks(
      [
        anchor({ id: 'o', date: '2025-12-31', balanceCents: 100_000 }),
        anchor({ id: 'c', date: '2026-01-31', balanceCents: 50_000 }), // should have been 150,000
      ],
      [activity({ date: '2026-01-10', amountCents: 50_000 })],
      '2025-11-16', '2026-03-16',
    )[0]
    expect(signCheck.differenceCents).toBe(-100_000)
    expect(signCheck.signSuspicion).toBe(true)
    const unrelated = rollForwardChecks(
      [
        anchor({ id: 'o', date: '2025-12-31', balanceCents: 100_000 }),
        anchor({ id: 'c', date: '2026-01-31', balanceCents: 140_000 }),
      ],
      [activity({ date: '2026-01-10', amountCents: 50_000 })],
      '2025-11-16', '2026-03-16',
    )[0]
    expect(unrelated.signSuspicion).toBe(false)
  })

  it('ignores pairs entirely outside the close window', () => {
    const checks = rollForwardChecks(
      [anchor({ id: 'old', date: '2020-01-31', balanceCents: 0 }), anchor({ id: 'old2', date: '2020-02-29', balanceCents: 1 })],
      [], '2025-11-16', '2026-08-14',
    )
    expect(checks).toEqual([])
  })
})

describe('daysBetween', () => {
  it('handles month and year boundaries', () => {
    expect(daysBetween('2025-12-31', '2026-01-01')).toBe(1)
    expect(daysBetween('2026-03-01', '2026-02-28')).toBe(-1)
  })
})
