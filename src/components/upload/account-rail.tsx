'use client'

import { useMemo, useState } from 'react'
// Native <a> anchors below, not next/link: ColumnMapper/AccountRail are bundled
// by esbuild and run outside the Next runtime in src/lib/import.postgres.ts,
// where importing next/link kills the script (preview request never fires).
import { NewAccountForm, type Account } from './new-account-form'
import { accountOptionLabels, activeAccountDestinations } from './account-destinations'

export function AccountRail({
  accounts,
  loadingAccounts,
  accountId,
  preselectedFromProfile,
  staleAccountMessage,
  onAccountIdChange,
  onAccountCreated,
  reviewId,
}: {
  accounts: Account[]
  loadingAccounts: boolean
  accountId: string | null
  preselectedFromProfile: boolean
  /** Shown when a previously selected/default account was cleared as unavailable. */
  staleAccountMessage?: string | null
  onAccountIdChange: (id: string) => void
  onAccountCreated?: (account: Account) => void
  /**
   * Review-scoped upload: destinations are limited to the review's accounts,
   * so a brand-new account could never be chosen here. Hide account creation
   * and offer archived-account recovery (Bank Accounts) and a way back to
   * the review instead.
   */
  reviewId?: string
}) {
  const reviewScoped = !!reviewId
  const [showNewAccount, setShowNewAccount] = useState(false)
  const showNewAccountForm = showNewAccount && !reviewScoped
  // Only active accounts are upload destinations. No account is auto-selected:
  // a sole (or replacement) account must be chosen explicitly, so clearing a
  // stale selection can never silently land money in a different account.
  const destinations = useMemo(() => activeAccountDestinations(accounts), [accounts])
  const labels = useMemo(() => accountOptionLabels(destinations), [destinations])

  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <p className="text-xs font-semibold text-foreground">Account</p>
        {!reviewScoped && !showNewAccount && (
          <button
            type="button"
            onClick={() => setShowNewAccount(true)}
            className="text-xs text-primary hover:underline"
          >
            + New account
          </button>
        )}
      </div>

      {showNewAccountForm ? (
        <NewAccountForm
          onCreated={(account) => {
            onAccountCreated?.(account)
            onAccountIdChange(account.id)
            setShowNewAccount(false)
          }}
          onCancel={() => setShowNewAccount(false)}
        />
      ) : loadingAccounts ? (
        <p className="text-xs text-muted-foreground">Loading accounts…</p>
      ) : destinations.length === 0 ? (
        <div>
          <p className="text-xs text-muted-foreground mb-1">
            {reviewScoped ? (
              <>No active accounts in this review are available for upload. Restore an archived account in <a className="text-primary hover:underline" href="/bank-accounts">Bank Accounts</a>.</>
            ) : (
              <>No active accounts available for upload. Create one, or restore an archived account in <a className="text-primary hover:underline" href="/bank-accounts">Bank Accounts</a>.</>
            )}
          </p>
          {reviewScoped ? (
            <a href={`/review/${encodeURIComponent(reviewId!)}`} className="text-xs text-primary hover:underline">
              ← Back to review
            </a>
          ) : (
            <button
              type="button"
              onClick={() => setShowNewAccount(true)}
              className="text-xs text-primary hover:underline"
            >
              Create your first account →
            </button>
          )}
        </div>
      ) : (
        <>
        <select
          value={accountId ?? ''}
          onChange={(e) => onAccountIdChange(e.target.value || '')}
          className={`w-full rounded-md border px-3 py-1.5 text-sm${!accountId ? ' account-throb' : ''}`}
          data-testid="account-select"
        >
          <option value="">— select account —</option>
          {destinations.map((a) => (
            <option key={a.id} value={a.id}>
              {labels.get(a.id) ?? a.name}
            </option>
          ))}
        </select>
        {staleAccountMessage && (
          <p className="mt-1 text-[10px] text-amber-700" role="status">{staleAccountMessage}{' '}
            <a className="underline" href="/bank-accounts">Restore it in Bank Accounts</a>
          </p>
        )}
        {preselectedFromProfile && !staleAccountMessage && (
          <p className="mt-1 text-[10px] text-muted-foreground">Pre-selected from your last import of this file format.</p>
        )}
        </>
      )}

      {!accountId && !showNewAccountForm && (
        <p className="text-[10px] text-amber-600 mt-1">Select an account to enable preview and import</p>
      )}
    </div>
  )
}
