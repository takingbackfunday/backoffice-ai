'use client'

import { useMemo, useState } from 'react'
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
}: {
  accounts: Account[]
  loadingAccounts: boolean
  accountId: string | null
  preselectedFromProfile: boolean
  /** Shown when a previously selected/default account was cleared as unavailable. */
  staleAccountMessage?: string | null
  onAccountIdChange: (id: string) => void
  onAccountCreated?: (account: Account) => void
}) {
  const [showNewAccount, setShowNewAccount] = useState(false)
  // Only active accounts are upload destinations. No account is auto-selected:
  // a sole (or replacement) account must be chosen explicitly, so clearing a
  // stale selection can never silently land money in a different account.
  const destinations = useMemo(() => activeAccountDestinations(accounts), [accounts])
  const labels = useMemo(() => accountOptionLabels(destinations), [destinations])

  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <p className="text-xs font-semibold text-foreground">Account</p>
        {!showNewAccount && (
          <button
            type="button"
            onClick={() => setShowNewAccount(true)}
            className="text-xs text-primary hover:underline"
          >
            + New account
          </button>
        )}
      </div>

      {showNewAccount ? (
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
            No active accounts available for upload. Create one, or restore an archived account in Bank Accounts.
          </p>
          <button
            type="button"
            onClick={() => setShowNewAccount(true)}
            className="text-xs text-primary hover:underline"
          >
            Create your first account →
          </button>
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
          <p className="mt-1 text-[10px] text-amber-700" role="status">{staleAccountMessage}</p>
        )}
        {preselectedFromProfile && !staleAccountMessage && (
          <p className="mt-1 text-[10px] text-muted-foreground">Pre-selected from your last import of this file format.</p>
        )}
        </>
      )}

      {!accountId && !showNewAccount && (
        <p className="text-[10px] text-amber-600 mt-1">Select an account to enable preview and import</p>
      )}
    </div>
  )
}
