'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { OnboardingBanner } from '@/components/onboarding/onboarding-banner'
import { BankAccountImportActions } from './bank-import-actions'
import { AccountActionsMenu } from './account-actions-menu'
import { AccountLifecycleDialog, type AccountImpact, type LifecycleDialogState } from './account-lifecycle-dialog'

export interface AccountData {
  id: string
  name: string
  type: string
  currency: string
  lastImportAt: string | null
  archivedAt: string | null
  updatedAt: string
  createdAt: string
  institution: { name: string }
}

interface Props {
  accounts: AccountData[]
  onboarding: boolean
  bankImportEnabled: boolean
}

interface ApiErrorBody {
  error?: string
  code?: string
}

async function readBody(response: Response): Promise<ApiErrorBody & { data?: AccountImpact & Partial<AccountData> }> {
  try {
    return (await response.json()) as ApiErrorBody & { data?: AccountImpact & Partial<AccountData> }
  } catch {
    return {}
  }
}

function AccountsTab({ accounts: initialAccounts, onboarding, bankImportEnabled }: Props) {
  const router = useRouter()
  const [overrides, setOverrides] = useState<Record<string, Partial<AccountData>>>({})
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(new Set())
  const [showArchived, setShowArchived] = useState(
    () => initialAccounts.length > 0 && initialAccounts.every((a) => a.archivedAt !== null),
  )
  const [dialog, setDialog] = useState<LifecycleDialogState | null>(null)
  const [busy, setBusy] = useState(false)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [dialogNotice, setDialogNotice] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ text: string; restoreAccountId?: string } | null>(null)
  const reviewRequest = useRef(0)

  const accounts = initialAccounts
    .filter((a) => !deletedIds.has(a.id))
    .map((a) => ({ ...a, ...overrides[a.id] }))
  const archivedCount = accounts.filter((a) => a.archivedAt !== null).length
  const visible = showArchived ? accounts : accounts.filter((a) => a.archivedAt === null)
  const byId = new Map(accounts.map((a) => [a.id, a]))

  async function handleSkip() {
    await fetch('/api/preferences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ onboardingStep: 'done' }),
    })
    router.push('/transactions')
  }

  const addHref = onboarding ? '/accounts/new?onboarding=1' : '/accounts/new'

  function applyPatchResult(data: Partial<AccountData> & { id: string }) {
    setOverrides((prev) => ({ ...prev, [data.id]: { ...prev[data.id], ...data } }))
  }

  function closeDialog() {
    reviewRequest.current += 1
    setDialog(null)
    setDialogError(null)
    setDialogNotice(null)
    setBusy(false)
  }

  function staleNotice() {
    setNotice({ text: 'This account changed elsewhere. The list has been refreshed — please try again.' })
    router.refresh()
  }

  async function patchAccount(
    account: AccountData,
    patch: { name: string } | { archived: boolean },
    expectedUpdatedAt: string,
  ): Promise<{ ok: true; data: Partial<AccountData> & { id: string } } | { ok: false; status: number; error: string; code?: string }> {
    const response = await fetch(`/api/accounts/${account.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...patch, expectedUpdatedAt }),
    })
    const body = await readBody(response)
    if (!response.ok || !body.data?.id) {
      return { ok: false, status: response.status, error: body.error ?? 'Could not save this account. Please try again.', code: body.code }
    }
    return { ok: true, data: body.data }
  }

  async function handleRename(account: AccountData, name: string) {
    setBusy(true)
    setDialogError(null)
    try {
      const result = await patchAccount(account, { name }, account.updatedAt)
      if (!result.ok) {
        if (result.status === 412) {
          closeDialog()
          staleNotice()
        } else {
          setDialogError(result.error)
        }
        return
      }
      applyPatchResult(result.data)
      const label = result.data.name ?? name
      closeDialog()
      setNotice({ text: `${label} renamed.` })
      router.refresh()
    } catch {
      setDialogError('Could not save this account. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function handleArchive(account: AccountData, expectedUpdatedAt: string, fromDialog: boolean) {
    setBusy(true)
    setDialogError(null)
    try {
      const result = await patchAccount(account, { archived: true }, expectedUpdatedAt)
      if (!result.ok) {
        if (result.code === 'ACCOUNT_PENDING_IMPORT') {
          setDialog({ kind: 'pending', account })
        } else if (result.status === 412) {
          closeDialog()
          staleNotice()
        } else if (fromDialog) {
          setDialogError(result.error)
        } else {
          setNotice({ text: result.error })
        }
        return
      }
      applyPatchResult(result.data)
      const label = result.data.name ?? account.name
      closeDialog()
      setNotice({ text: `${label} archived.`, restoreAccountId: account.id })
      router.refresh()
    } catch {
      if (fromDialog) setDialogError('Could not archive this account. Please try again.')
      else setNotice({ text: 'Could not archive this account. Please try again.' })
    } finally {
      setBusy(false)
    }
  }

  async function handleRestore(account: AccountData) {
    setNotice(null)
    try {
      const result = await patchAccount(account, { archived: false }, account.updatedAt)
      if (!result.ok) {
        if (result.status === 412) staleNotice()
        else setNotice({ text: result.error })
        return
      }
      applyPatchResult(result.data)
      setNotice({ text: `${result.data.name ?? account.name} restored.` })
      router.refresh()
    } catch {
      setNotice({ text: 'Could not restore this account. Please try again.' })
    }
  }

  async function loadReview(account: AccountData, refreshed: boolean) {
    const request = ++reviewRequest.current
    setDialog({ kind: 'delete', account, phase: 'loading' })
    setDialogError(null)
    setDialogNotice(null)
    setBusy(true)
    try {
      const response = await fetch(`/api/accounts/${account.id}`)
      const body = await readBody(response)
      if (reviewRequest.current !== request) return
      if (!response.ok || !body.data) {
        setDialog({
          kind: 'delete',
          account,
          phase: 'error',
          error: body.error ?? 'Could not check what depends on this account.',
        })
        return
      }
      const review = body.data as AccountImpact
      if (review.pendingImport) {
        setDialog({ kind: 'pending', account })
        return
      }
      setDialog({ kind: 'delete', account, phase: 'review', review })
      if (refreshed) setDialogNotice('Information changed — review refreshed.')
    } catch {
      if (reviewRequest.current !== request) return
      setDialog({ kind: 'delete', account, phase: 'error', error: 'Could not check what depends on this account.' })
    } finally {
      if (reviewRequest.current === request) setBusy(false)
    }
  }

  async function handleDelete(account: AccountData, expectedUpdatedAt: string) {
    setBusy(true)
    setDialogError(null)
    try {
      const response = await fetch(`/api/accounts/${account.id}?expectedUpdatedAt=${encodeURIComponent(expectedUpdatedAt)}`, {
        method: 'DELETE',
      })
      const body = response.status === 204 ? {} : await readBody(response)
      if (response.ok) {
        setDeletedIds((prev) => new Set(prev).add(account.id))
        closeDialog()
        setNotice({ text: `${account.name} deleted.` })
        router.refresh()
        return
      }
      if (response.status === 412 || body.code === 'ACCOUNT_BLOCKED') {
        await loadReview(account, true)
        return
      }
      if (body.code === 'ACCOUNT_PENDING_IMPORT') {
        setDialog({ kind: 'pending', account })
        return
      }
      setDialogError(body.error ?? 'Could not delete this account. Please try again.')
    } catch {
      setDialogError('Could not delete this account. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  function openDialog(next: LifecycleDialogState) {
    setNotice(null)
    setDialogError(null)
    setDialogNotice(null)
    setDialog(next)
  }

  const noticeAccount = notice?.restoreAccountId ? byId.get(notice.restoreAccountId) : undefined

  return (
    <>
      {onboarding && (
        <OnboardingBanner
          step={2}
          message="Add your first bank account or credit card to start importing transactions."
          onSkip={handleSkip}
        />
      )}

      <div className="flex items-center justify-between mb-4 gap-3">
        <p className="text-sm text-muted-foreground">
          Accounts are used to group transactions. Each account belongs to an institution.
        </p>
        <a
          href={addHref}
          className="shrink-0 rounded-md bg-[#3C3489] px-4 py-1.5 text-sm font-medium text-[#EEEDFE] hover:bg-[#2d2770] transition-colors"
          data-testid="add-account-btn"
        >
          + Add account
        </a>
      </div>

      {notice && (
        <p className="mb-4 flex flex-wrap items-center gap-2 text-sm" role="status">
          <span>{notice.text}</span>
          {noticeAccount && (
            <button type="button" className="underline underline-offset-2" onClick={() => void handleRestore(noticeAccount)}>
              Restore
            </button>
          )}
          <button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </p>
      )}

      {archivedCount > 0 && (
        <label className="mb-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
          Show archived ({archivedCount})
        </label>
      )}

      {accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground rounded-lg border border-dashed px-4 py-8 text-center">
          No accounts yet. Add one to start importing transactions.
        </p>
      ) : visible.length === 0 ? (
        <p className="text-sm text-muted-foreground rounded-lg border border-dashed px-4 py-8 text-center">
          No active accounts. Show archived accounts above to restore or delete one.
        </p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="accounts-list">
          {visible.map((a) => (
            <li key={a.id} className="flex flex-col gap-3 rounded-lg border bg-background px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-sm font-medium">
                  <a href={`/transactions?accountId=${a.id}`} className="hover:underline underline-offset-2">
                    {a.name}
                  </a>
                  {a.archivedAt !== null && (
                    <span className="ml-2 rounded-full border px-2 py-0.5 text-xs text-muted-foreground">Archived</span>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {a.institution.name} · {a.type.replace(/_/g, ' ')} · {a.currency}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-3">
                <span className="text-xs text-muted-foreground">
                  {a.lastImportAt
                    ? `Last import: ${new Date(a.lastImportAt).toLocaleDateString()}`
                    : 'Never imported'}
                </span>
                {bankImportEnabled && a.archivedAt === null && <BankAccountImportActions account={a} />}
                <AccountActionsMenu
                  account={a}
                  onRename={(account) => openDialog({ kind: 'rename', account })}
                  onArchive={(account) => openDialog({ kind: 'archive', account })}
                  onRestore={(account) => void handleRestore(account)}
                  onDelete={(account) => void loadReview(account, false)}
                />
              </div>
            </li>
          ))}
        </ul>
      )}

      <AccountLifecycleDialog
        state={dialog}
        busy={busy}
        error={dialogError}
        notice={dialogNotice}
        onCancel={closeDialog}
        onRename={(account, name) => void handleRename(account, name)}
        onArchive={(account, expectedUpdatedAt) => void handleArchive(account, expectedUpdatedAt, true)}
        onDelete={(account, expectedUpdatedAt) => void handleDelete(account, expectedUpdatedAt)}
        onRetryReview={(account) => void loadReview(account, false)}
      />
    </>
  )
}

export function BankAccountsClient({ accounts, onboarding, bankImportEnabled }: Props) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Bank Accounts &amp; Cards</h1>
        <p className="text-sm text-muted-foreground mt-1">Manage accounts and fetch supported bank transactions.</p>
      </div>
      <AccountsTab accounts={accounts} onboarding={onboarding} bankImportEnabled={bankImportEnabled} />
    </div>
  )
}
