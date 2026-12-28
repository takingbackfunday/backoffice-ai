'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { OnboardingBanner } from '@/components/onboarding/onboarding-banner'
import { BankAccountImportActions } from './bank-import-actions'
import { AccountActionsMenu } from './account-actions-menu'
import {
  accountDistinguishingRef, accountMonthTransactionsHref, accountTransactionsHref, accountUploadHref,
} from './account-links'
import { AccountLifecycleDialog, type AccountImpact, type LifecycleAction, type LifecycleDialogState } from './account-lifecycle-dialog'

export interface AccountData {
  id: string; name: string; type: string; currency: string
  bankAccountHint?: string | null
  lastImportAt: string | null; archivedAt: string | null; updatedAt: string; createdAt: string
  institution: { name: string }
}

export const ARCHIVED_ACCOUNT_UPLOAD_MESSAGE =
  'Archived account — restore in Bank Accounts before importing.'
export const REFRESH_FAILED_MESSAGE = 'Could not refresh. Figures may be out of date.'
export const REFRESH_PENDING_MESSAGE = 'Refreshing…'
/** How long to wait for a new server render before calling a refresh failed. */
export const REFRESH_TIMEOUT_MS = 8000
export const ACTION_CANCELLED_MESSAGE = 'Action cancelled — no changes saved.'
interface Props { accounts: AccountData[]; onboarding: boolean; bankImportEnabled: boolean; renderToken?: string }
interface Body { error?: string; code?: string; data?: unknown; captureId?: string }

async function readBody(response: Response): Promise<Body> {
  try { return (await response.json()) as Body } catch { return {} }
}

/** Only a well-formed review for the requested account may enable Delete. */
function parseReview(data: unknown, expectedId: string): AccountImpact | null {
  if (!data || typeof data !== 'object') return null
  const r = data as Record<string, unknown>
  if (r.id !== expectedId || typeof r.name !== 'string' || !r.name || typeof r.updatedAt !== 'string' || !r.updatedAt) return null
  if (!(r.archivedAt === null || typeof r.archivedAt === 'string') || typeof r.pendingImport !== 'boolean' || !Array.isArray(r.blockers)) return null
  const blockers: AccountImpact['blockers'] = []
  for (const b of r.blockers) {
    if (!b || typeof b.label !== 'string' || !Number.isSafeInteger(b.count) || b.count <= 0) return null
    if (b.hint !== undefined && (typeof b.hint !== 'string' || !b.hint.trim() || b.hint.length > 300)) return null
    blockers.push({ label: b.label, count: b.count, ...(b.hint !== undefined ? { hint: b.hint } : {}) })
  }
  return {
    id: r.id as string, name: r.name, updatedAt: r.updatedAt, archivedAt: r.archivedAt as string | null,
    pendingImport: r.pendingImport,
    captureId: typeof r.captureId === 'string' ? r.captureId : undefined,
    blockers,
  }
}

function isPatchData(data: unknown, id: string): data is AccountData {
  if (!data || typeof data !== 'object') return false
  const d = data as Record<string, unknown>
  return d.id === id && typeof d.name === 'string' && typeof d.updatedAt === 'string'
    && (d.archivedAt === null || typeof d.archivedAt === 'string' || d.archivedAt === undefined)
}

function AccountsTab({ accounts: initialAccounts, onboarding, bankImportEnabled, renderToken }: Props) {
  const router = useRouter()
  const [overrides, setOverrides] = useState<Record<string, AccountData>>({})
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(new Set())
  const [showArchived, setShowArchived] = useState(false)
  const [dialog, setDialog] = useState<LifecycleDialogState | null>(null)
  const [busy, setBusy] = useState(false)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [dialogNotice, setDialogNotice] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ text: string; restoreAccountId?: string } | null>(null)
  // `router.refresh()` returns void: it cannot report failure. A refresh only
  // counts as landed when the server sends a new render token; if none arrives
  // in time we say so, and a hard render failure surfaces in error.tsx instead.
  const [refreshState, setRefreshState] = useState<'idle' | 'pending' | 'failed'>('idle')
  const seenRenderToken = useRef(renderToken)
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const reviewRequest = useRef(0)

  useEffect(() => {
    if (renderToken === seenRenderToken.current) return
    seenRenderToken.current = renderToken
    if (refreshTimer.current) clearTimeout(refreshTimer.current)
    refreshTimer.current = null
    setRefreshState('idle')
  }, [renderToken])

  useEffect(() => () => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current)
  }, [])

  function refreshSafely() {
    if (refreshTimer.current) clearTimeout(refreshTimer.current)
    setRefreshState('pending')
    try {
      router.refresh()
    } catch {
      setRefreshState('failed')
      return
    }
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = null
      setRefreshState((state) => (state === 'pending' ? 'failed' : state))
    }, REFRESH_TIMEOUT_MS)
  }

  // A local override never shadows a newer refreshed prop.
  const accounts = initialAccounts.filter((a) => !deletedIds.has(a.id)).map((a) => {
    const o = overrides[a.id]
    return o && o.updatedAt >= a.updatedAt ? o : a
  })
  const archivedCount = accounts.filter((a) => a.archivedAt !== null).length
  const showAllArchived = accounts.length > 0 && archivedCount === accounts.length
  const effectiveShowArchived = showArchived || showAllArchived
  const visible = effectiveShowArchived ? accounts : accounts.filter((a) => a.archivedAt === null)
  const byId = new Map(accounts.map((a) => [a.id, a]))

  const addHref = onboarding ? '/accounts/new?onboarding=1' : '/accounts/new'
  async function handleSkip() {
    await fetch('/api/preferences', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ onboardingStep: 'done' }) })
    router.push('/transactions')
  }
  function closeDialog() {
    reviewRequest.current += 1
    setDialog(null); setDialogError(null); setDialogNotice(null); setBusy(false)
  }

  /** Cancel honesty: say nothing was saved instead of leaving a silent, stale-looking page. */
  function cancelDialog() {
    const wasActionDialog = dialog !== null && dialog.kind !== 'pending'
    closeDialog()
    if (wasActionDialog) setNotice({ text: ACTION_CANCELLED_MESSAGE })
  }
  function fail(message: string, surface: 'dialog' | 'notice') {
    if (surface === 'dialog') setDialogError(message); else setNotice({ text: message })
  }

  /** The one PATCH handler behind rename, archive, archive-instead and restore. */
  async function mutateAccount(account: AccountData, patch: { name: string } | { archived: boolean }, expectedUpdatedAt: string, surface: 'dialog' | 'notice', onSuccess: (data: AccountData) => void) {
    setBusy(true)
    if (surface === 'dialog') setDialogError(null); else setNotice(null)
    try {
      const response = await fetch(`/api/accounts/${account.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...patch, expectedUpdatedAt }),
      })
      const body = await readBody(response)
      if (response.ok && isPatchData(body.data, account.id)) {
        const data = { ...account, ...body.data }
        setOverrides((prev) => ({ ...prev, [data.id]: data }))
        onSuccess(data)
        refreshSafely()
        return
      }
      const message = response.ok ? 'Could not verify the change. Refresh this page.' : (body.error ?? 'Could not save this account. Please try again.')
      if (response.status === 412) {
        closeDialog()
        setNotice({ text: 'This account changed elsewhere. The list has been refreshed — please try again.' })
        refreshSafely()
      } else if (body.code === 'ACCOUNT_PENDING_IMPORT') {
        setDialog({ kind: 'pending', account, captureId: body.captureId })
      } else fail(message, surface)
    } catch {
      fail('Could not save this account. Please try again.', surface)
    } finally { setBusy(false) }
  }

  function submitAction(action: LifecycleAction) {
    if (action.type === 'rename') {
      void mutateAccount(action.account, { name: action.name }, action.account.updatedAt, 'dialog', (data) => {
        closeDialog(); setNotice({ text: `${data.name} renamed.` })
      })
    } else if (action.type === 'archive') {
      void mutateAccount(action.account, { archived: true }, action.expectedUpdatedAt, 'dialog', (data) => {
        closeDialog(); setNotice({ text: `${data.name ?? action.displayName} archived.`, restoreAccountId: action.account.id })
      })
    } else void handleDelete(action.account, action.expectedUpdatedAt)
  }

  function restoreAccount(account: AccountData) {
    void mutateAccount(account, { archived: false }, account.updatedAt, 'notice', (data) => {
      setNotice({ text: `${data.name ?? account.name} restored.` })
    })
  }

  async function loadReview(account: AccountData, refreshed: boolean) {
    const request = ++reviewRequest.current
    setDialog({ kind: 'delete', account, phase: 'loading' })
    setDialogError(null); setDialogNotice(null); setBusy(true)
    try {
      const response = await fetch(`/api/accounts/${account.id}`)
      const body = await readBody(response)
      if (reviewRequest.current !== request) return
      const review = response.ok ? parseReview(body.data, account.id) : null
      if (!review) {
        setDialog({
          kind: 'delete', account, phase: 'error',
          error: !response.ok ? (body.error ?? 'Could not check what depends on this account.')
            : 'The account review was unexpected. Nothing was deleted — please retry.',
        })
      } else if (review.pendingImport) setDialog({ kind: 'pending', account, captureId: review.captureId })
      else {
        setDialog({ kind: 'delete', account, phase: 'review', review })
        if (refreshed) setDialogNotice('Information changed — review refreshed.')
      }
    } catch {
      if (reviewRequest.current === request) setDialog({ kind: 'delete', account, phase: 'error', error: 'Could not check what depends on this account.' })
    } finally { if (reviewRequest.current === request) setBusy(false) }
  }

  async function handleDelete(account: AccountData, expectedUpdatedAt: string) {
    setBusy(true); setDialogError(null)
    try {
      const response = await fetch(`/api/accounts/${account.id}?expectedUpdatedAt=${encodeURIComponent(expectedUpdatedAt)}`, { method: 'DELETE' })
      if (response.status === 204) {
        setDeletedIds((prev) => new Set(prev).add(account.id))
        closeDialog(); setNotice({ text: `${account.name} deleted.` }); refreshSafely()
        return
      }
      const body = await readBody(response)
      if (response.status === 412 || body.code === 'ACCOUNT_BLOCKED') await loadReview(account, true)
      else if (body.code === 'ACCOUNT_PENDING_IMPORT') setDialog({ kind: 'pending', account })
      else setDialogError(body.error ?? 'Could not delete this account. Please try again.')
    } catch { setDialogError('Could not delete this account. Please try again.') }
    finally { setBusy(false) }
  }

  function openDialog(next: LifecycleDialogState) {
    setNotice(null); setDialogError(null); setDialogNotice(null); setDialog(next)
  }

  const noticeAccount = notice?.restoreAccountId ? byId.get(notice.restoreAccountId) : undefined

  return (
    <>
      {onboarding && !showAllArchived && <OnboardingBanner step={2} message="Add your first bank account or credit card to start importing transactions." onSkip={handleSkip} />}
      <div className="flex items-center justify-between mb-4 gap-3">
        <p className="text-sm text-muted-foreground">Accounts are used to group transactions. Each account belongs to an institution.</p>
        <a href={addHref} className="shrink-0 rounded-md bg-[#3C3489] px-4 py-1.5 text-sm font-medium text-[#EEEDFE] hover:bg-[#2d2770] transition-colors" data-testid="add-account-btn">+ Add account</a>
      </div>
      {refreshState === 'pending' && (
        <p className="mb-4 text-sm text-muted-foreground" role="status">{REFRESH_PENDING_MESSAGE}</p>
      )}
      {refreshState === 'failed' && (
        <p className="mb-4 flex flex-wrap items-center gap-2 text-sm text-destructive" role="alert">
          <span>{REFRESH_FAILED_MESSAGE}</span>
          <button type="button" className="underline underline-offset-2" onClick={refreshSafely}>Refresh again</button>
          <button type="button" className="underline underline-offset-2" onClick={() => window.location.reload()}>Reload page</button>
        </p>
      )}
      {notice && (
        <p className="mb-4 flex flex-wrap items-center gap-2 text-sm" role="status">
          <span>{notice.text}</span>
          {noticeAccount?.archivedAt && <button type="button" disabled={busy} className="underline underline-offset-2" onClick={() => restoreAccount(noticeAccount)}>Restore</button>}
          <button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => setNotice(null)}>Dismiss</button>
        </p>
      )}
      {archivedCount > 0 && (
        <label className="mb-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={effectiveShowArchived} disabled={showAllArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          Show archived ({archivedCount})
        </label>
      )}
      {accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground rounded-lg border border-dashed px-4 py-8 text-center">No accounts yet. Add one to start importing transactions.</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="accounts-list">
          {visible.map((a) => (
            <li key={a.id} className="flex flex-col gap-3 rounded-lg border bg-background px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-sm font-medium">
                  <a href={accountTransactionsHref(a.id)} className="hover:underline underline-offset-2">{a.name}</a>
                  {a.archivedAt !== null && <span className="ml-2 rounded-full border px-2 py-0.5 text-xs text-muted-foreground">Archived</span>}
                </p>
                <p className="text-xs text-muted-foreground">{a.institution.name} · {a.type.replace(/_/g, ' ')} · {a.currency} · {accountDistinguishingRef(a)}</p>
                {a.archivedAt !== null && <p className="text-xs text-muted-foreground">{ARCHIVED_ACCOUNT_UPLOAD_MESSAGE}</p>}
              </div>
              <div className="flex flex-wrap items-center justify-end gap-3">
                <span className="text-xs text-muted-foreground">{a.lastImportAt ? `Last import: ${a.lastImportAt.slice(0, 10)} UTC` : 'Never imported'}</span>
                <a className="text-xs text-primary hover:underline" href={accountMonthTransactionsHref(a.id, new Date(), 0)}>This month</a>
                <a className="text-xs text-primary hover:underline" href={accountMonthTransactionsHref(a.id, new Date(), -1)}>Last month</a>
                {a.archivedAt === null && (
                  <a className="text-xs text-primary hover:underline" href={accountUploadHref(a.id)}>Upload file</a>
                )}
                {bankImportEnabled && a.archivedAt === null && <BankAccountImportActions account={a} />}
                <AccountActionsMenu account={a} disabled={busy}
                  onRename={(account) => openDialog({ kind: 'rename', account })}
                  onArchive={(account) => openDialog({ kind: 'archive', account })}
                  onRestore={(account) => restoreAccount(account)}
                  onDelete={(account) => void loadReview(account, false)} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <AccountLifecycleDialog key={dialog?.kind ?? 'closed'} state={dialog} busy={busy} error={dialogError} notice={dialogNotice}
        onCancel={cancelDialog} onSubmit={submitAction} onRetryReview={(account) => void loadReview(account, false)} />
    </>
  )
}

export function BankAccountsClient({ accounts, onboarding, bankImportEnabled, renderToken }: Props) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Bank Accounts &amp; Cards</h1>
        <p className="text-sm text-muted-foreground mt-1">Manage accounts and fetch supported bank transactions.</p>
      </div>
      <AccountsTab accounts={accounts} onboarding={onboarding} bankImportEnabled={bankImportEnabled} renderToken={renderToken} />
    </div>
  )
}
