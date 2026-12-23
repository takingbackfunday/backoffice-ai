import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AccountRail } from './account-rail'
import type { Account } from './new-account-form'

const ACTIVE: Account = {
  id: 'acc-active',
  name: 'Checking',
  currency: 'USD',
  type: 'CHECKING',
  archivedAt: null,
  institution: { name: 'Chase' },
}

function rail(overrides: Partial<Parameters<typeof AccountRail>[0]> = {}) {
  return renderToStaticMarkup(
    <AccountRail
      accounts={[ACTIVE]}
      loadingAccounts={false}
      accountId={null}
      preselectedFromProfile={false}
      onAccountIdChange={() => {}}
      {...overrides}
    />,
  )
}

describe('AccountRail', () => {
  it('keeps new-account creation in the ordinary (non-review) flow', () => {
    const html = rail()
    expect(html).toContain('+ New account')
    expect(html).toContain('data-testid="account-select"')
    expect(html).not.toContain('Back to review')
  })

  it('hides new-account creation in a review-scoped upload but keeps the account choices', () => {
    const html = rail({ reviewId: 'r1' })
    expect(html).not.toContain('+ New account')
    expect(html).not.toContain('Create your first account')
    expect(html).not.toContain('Account name')
    expect(html).toContain('data-testid="account-select"')
    expect(html).toContain('Checking')
  })

  it('offers Bank Accounts recovery and a return to the review when a review-scoped upload has no active accounts', () => {
    const html = rail({ accounts: [], reviewId: 'r1' })
    expect(html).toContain('No active accounts in this review')
    expect(html).toContain('href="/bank-accounts"')
    expect(html).toContain('Bank Accounts')
    expect(html).toContain('href="/review/r1"')
    expect(html).toContain('Back to review')
    expect(html).not.toContain('+ New account')
    expect(html).not.toContain('Create your first account')
  })

  it('preserves account creation in the ordinary empty state, with the Bank Accounts recovery link', () => {
    const html = rail({ accounts: [] })
    expect(html).toContain('Create your first account')
    expect(html).toContain('href="/bank-accounts"')
    expect(html).not.toContain('Back to review')
  })

  it('links to Bank Accounts from a stale-selection message', () => {
    const html = rail({
      reviewId: 'r1',
      staleAccountMessage: 'The previously selected account is no longer available for upload (it may be archived).',
    })
    expect(html).toContain('no longer available for upload')
    expect(html).toContain('href="/bank-accounts"')
    expect(html).toContain('Restore it in Bank Accounts')
  })
})
