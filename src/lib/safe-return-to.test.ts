import { describe, expect, it } from 'vitest'
import { safeReturnTo } from './safe-return-to'

describe('safeReturnTo', () => {
  it.each([
    '/transactions?accountId=abc&dateFrom=2026-11-01&dateTo=2026-11-30&page=2',
    '/transactions?categoryGroupId=grp-1',
    '/transactions?categoryId=cat-1&categoryGroupId=grp-1&projectId=proj-1&page=3',
    '/review/a-b_2', '/bank-accounts', '/tax-close/abc?periodId=dec',
  ])('preserves %s', target => expect(safeReturnTo(target)).toBe(target))

  it.each([
    undefined, 42, '//external.test', '/\\external.test', 'javascript:alert(1)',
    '/x/../transactions', '/review/%2e%2e/transactions', '/review/a%2Fb',
    '/transactions#ignored', '/transactions?returnTo=/review/x', '/transactions?accountId=a&%61ccountId=b',
    '/transactions?categoryGroupId=a&categoryGroupId=b', '/transactions?categoryGroupId=',
    '/tax-close/x?accountId=b', '/bank-accounts?x=y', '/review/x\n', '/review/' + 'x'.repeat(2048),
  ])('rejects unsafe or ambiguous targets (%#)', target => expect(safeReturnTo(target)).toBeNull())
})
