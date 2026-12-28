'use client'

import { useState, type ComponentProps, type FormEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { accountDistinguishingRef } from './account-links'
import type { AccountData } from './bank-accounts-client'

export interface AccountBlocker { label: string; count: number; hint?: string }
export interface AccountImpact {
  id: string; name: string; updatedAt: string; archivedAt: string | null
  blockers: AccountBlocker[]; pendingImport: boolean; captureId?: string
}
export type LifecycleDialogState =
  | { kind: 'rename'; account: AccountData }
  | { kind: 'archive'; account: AccountData }
  | { kind: 'pending'; account: AccountData; captureId?: string }
  | { kind: 'delete'; account: AccountData; phase: 'loading' | 'error' | 'review'; review?: AccountImpact; error?: string }
export type LifecycleAction =
  | { type: 'rename'; account: AccountData; name: string }
  | { type: 'archive'; account: AccountData; expectedUpdatedAt: string; displayName: string }
  | { type: 'delete'; account: AccountData; expectedUpdatedAt: string }

interface Props {
  state: LifecycleDialogState | null
  busy: boolean
  error: string | null
  notice: string | null
  onCancel: () => void
  onSubmit: (action: LifecycleAction) => void
  onRetryReview: (account: AccountData) => void
}

function Footers({ busy, cancelDisabled, onCancel, cancelLabel = 'Cancel', primaryLabel, onPrimary, destructive, primaryDisabled, submit }: {
  busy: boolean; cancelDisabled: boolean; onCancel: () => void
  cancelLabel?: string | null; primaryLabel?: string | null; onPrimary?: () => void
  destructive?: boolean; primaryDisabled?: boolean; submit?: boolean
}) {
  return (
    <>
      {cancelLabel && (
        <Button type="button" variant="outline" disabled={cancelDisabled} onClick={onCancel}>{cancelLabel}</Button>
      )}
      {primaryLabel && (
        <Button type={submit ? 'submit' : 'button'} variant={destructive ? 'destructive' : 'default'} disabled={busy || primaryDisabled} onClick={submit ? undefined : onPrimary}>
          {primaryLabel}
        </Button>
      )}
    </>
  )
}

/** The single shared confirmation dialog for rename / archive / delete review. */
export function AccountLifecycleDialog({ state, busy, error, notice, onCancel, onSubmit, onRetryReview }: Props) {
  const [draftName, setDraft] = useState<string | null>(null)
  const account = state?.account ?? null
  // Cancel stays available while a delete review loads, so a slow check can be abandoned.
  const loading = state?.kind === 'delete' && state.phase === 'loading'
  const cancelDisabled = busy && !loading
  const ref = account ? accountDistinguishingRef(account) : ''

  function submitRename(event: FormEvent) {
    event.preventDefault()
    if (state?.kind !== 'rename' || busy) return
    const name = (draftName ?? state.account.name).trim()
    if (name && name !== state.account.name) onSubmit({ type: 'rename', account: state.account, name })
  }

  let title = ''
  let body: ReactNode = null
  let footer: ReactNode = null
  const footers = (props: Omit<ComponentProps<typeof Footers>, 'busy' | 'cancelDisabled' | 'onCancel'>) => (
    <Footers {...props} busy={busy} cancelDisabled={cancelDisabled} onCancel={onCancel} />
  )

  if (state?.kind === 'rename' && account) {
    title = `Rename ${account.name} (${ref})`
    const value = draftName ?? account.name
    body = (
      <div className="space-y-3">
        <label className="block text-sm font-medium" htmlFor="account-rename-name">Account name</label>
        <input id="account-rename-name" type="text" className="w-full rounded-md border px-3 py-2 text-sm" value={value} autoFocus
          maxLength={200} onChange={(e) => setDraft(e.target.value)} />
        <p className="text-xs text-muted-foreground">
          Rules that match an account name may work differently on future imports.{' '}
          <a className="underline underline-offset-2" href="/rules">Rules</a>
        </p>
      </div>
    )
    footer = footers({ primaryLabel: busy ? 'Saving…' : 'Save name', submit: true, primaryDisabled: !value.trim() || value.trim() === account.name })
  } else if (state?.kind === 'archive' && account) {
    title = `Archive ${account.name}?`
    body = <p>Hide {account.name} ({ref}) from new entries and imports? Its transactions will still appear in reports.</p>
    footer = footers({ primaryLabel: busy ? 'Archiving…' : 'Archive', onPrimary: () => onSubmit({ type: 'archive', account, expectedUpdatedAt: account.updatedAt, displayName: account.name }) })
  } else if (state?.kind === 'pending' && account) {
    title = 'Bank import in progress'
    body = (
      <div className="space-y-3">
        <p>Finish or discard the bank import for {account.name} ({ref}) first. Nothing will be imported or deleted until you do.</p>
        <p><a className="underline underline-offset-2" href={state.captureId ? `/upload?bankImport=${encodeURIComponent(state.captureId)}` : '/upload'}>Go to the bank import</a></p>
      </div>
    )
    footer = footers({ cancelLabel: null, primaryLabel: 'Done', onPrimary: onCancel })
  } else if (state?.kind === 'delete' && account) {
    title = `Delete ${state.review?.name ?? account.name}?`
    if (state.phase === 'loading') {
      body = <p role="status">Checking what depends on this account…</p>
      footer = footers({ primaryLabel: null })
    } else if (state.phase === 'error') {
      body = <div className="space-y-2"><p>{state.error ?? 'Could not check what depends on this account.'}</p><p>The account has not been deleted.</p></div>
      footer = footers({ primaryLabel: 'Retry', onPrimary: () => onRetryReview(account) })
    } else if (state.review) {
      const review = state.review
      const reviewedRef = ref
      if (review.blockers.length > 0) {
        const reviewedArchived = review.archivedAt !== null
        title = `Delete ${review.name} (${reviewedRef})?`
        const hintBlockers = review.blockers.filter((b, i, all) => b.hint && all.findIndex((x) => x.hint === b.hint) === i)
        body = (
          <div className="space-y-2">
            <p>{review.name} ({reviewedRef}) is in use: {review.blockers.map((b) => `${b.count} ${b.label}`).join(', ')}. Deleting it would break those records.</p>
            {hintBlockers.map((b) => <p key={b.label} className="text-xs text-muted-foreground">{b.hint}</p>)}
            {!reviewedArchived && <p>Archiving instead hides it from new entries and imports; its transactions still appear in reports.</p>}
          </div>
        )
        footer = reviewedArchived
          ? footers({ cancelLabel: null, primaryLabel: 'Done', onPrimary: onCancel })
          : footers({ primaryLabel: busy ? 'Archiving…' : 'Archive instead', onPrimary: () => onSubmit({ type: 'archive', account, expectedUpdatedAt: review.updatedAt, displayName: review.name }) })
      } else {
        body = (
          <div className="space-y-2">
            <p>Permanently delete {review.name} ({reviewedRef}) at {account.institution.name}? This can&apos;t be undone.</p>
            <p className="text-xs text-muted-foreground">{account.institution.name} · {account.type.replace(/_/g, ' ')} · {account.currency} · {reviewedRef}</p>
          </div>
        )
        footer = footers({ primaryLabel: busy ? 'Deleting…' : 'Delete account', destructive: true, onPrimary: () => onSubmit({ type: 'delete', account, expectedUpdatedAt: review.updatedAt }) })
      }
    }
  }

  const inner = (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="sr-only">{title}</DialogDescription>
      </DialogHeader>
      {notice && <p className="text-sm text-muted-foreground" role="status">{notice}</p>}
      {body}
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      {footer && <DialogFooter>{footer}</DialogFooter>}
    </>
  )

  return (
    <Dialog open={state !== null} onOpenChange={(next) => { if (!next && !cancelDisabled) onCancel() }}>
      <DialogContent>
        {state?.kind === 'rename'
          ? <form className="space-y-4" onSubmit={submitRename}>{inner}</form>
          : <div className="space-y-4">{inner}</div>}
      </DialogContent>
    </Dialog>
  )
}
