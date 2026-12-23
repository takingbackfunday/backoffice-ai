'use client'

import { useState, type FormEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { AccountData } from './bank-accounts-client'

export interface AccountBlocker {
  label: string
  count: number
}

export interface AccountImpact {
  id: string
  name: string
  updatedAt: string
  archivedAt: string | null
  blockers: AccountBlocker[]
  pendingImport: boolean
}

export type LifecycleDialogState =
  | { kind: 'rename'; account: AccountData }
  | { kind: 'archive'; account: AccountData }
  | { kind: 'pending'; account: AccountData }
  | { kind: 'delete'; account: AccountData; phase: 'loading' | 'error' | 'review'; review?: AccountImpact; error?: string }

interface Props {
  state: LifecycleDialogState | null
  busy: boolean
  error: string | null
  notice: string | null
  onCancel: () => void
  onRename: (account: AccountData, name: string) => void
  onArchive: (account: AccountData, expectedUpdatedAt: string) => void
  onDelete: (account: AccountData, expectedUpdatedAt: string) => void
  onRetryReview: (account: AccountData) => void
}

function blockerSentence(name: string, blockers: AccountBlocker[]): string {
  const parts = blockers.map((b) => `${b.count} ${b.label}`)
  return `${name} is in use: ${parts.join(', ')}. Deleting it would break those records.`
}

/** The single shared confirmation dialog for rename / archive / delete review. */
export function AccountLifecycleDialog({ state, busy, error, notice, onCancel, onRename, onArchive, onDelete, onRetryReview }: Props) {
  const [draft, setDraft] = useState<{ key: string; value: string } | null>(null)
  const renameKey = state?.kind === 'rename' ? `${state.kind}:${state.account.id}` : null
  const draftName = renameKey && draft?.key === renameKey ? draft.value : null
  const open = state !== null
  const account = state?.account ?? null
  const archived = !!account && account.archivedAt !== null

  function close(next: boolean) {
    if (!next && !busy) onCancel()
  }

  function submitRename(event: FormEvent) {
    event.preventDefault()
    if (!state || state.kind !== 'rename' || busy) return
    const name = (draftName ?? state.account.name).trim()
    if (!name || name === state.account.name) return
    onRename(state.account, name)
  }

  let title = ''
  let body: ReactNode = null
  let footer: ReactNode = null

  if (state?.kind === 'rename' && account) {
    title = `Rename ${account.name}`
    const value = draftName ?? account.name
    const unchanged = value.trim() === account.name || value.trim() === ''
    body = (
      <div className="space-y-3">
        <label className="block text-sm font-medium" htmlFor="account-rename-name">
          Account name
        </label>
        <input
          id="account-rename-name"
          type="text"
          className="w-full rounded-md border px-3 py-2 text-sm"
          value={value}
          autoFocus
          onChange={(event) => setDraft({ key: renameKey ?? '', value: event.target.value })}
        />
        <p className="text-xs text-muted-foreground">
          Rules that match an account name may work differently on future imports.{' '}
          <a className="underline underline-offset-2" href="/rules">
            Rules
          </a>
        </p>
      </div>
    )
    footer = (
      <>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || unchanged}>
          {busy ? 'Saving…' : 'Save name'}
        </Button>
      </>
    )
  } else if (state?.kind === 'archive' && account) {
    title = `Archive ${account.name}?`
    body = <p>Hide {account.name} from new entries and imports? Its transactions will still appear in reports.</p>
    footer = (
      <>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" disabled={busy} onClick={() => onArchive(account, account.updatedAt)}>
          {busy ? 'Archiving…' : 'Archive'}
        </Button>
      </>
    )
  } else if (state?.kind === 'pending' && account) {
    title = 'Bank import in progress'
    body = (
      <div className="space-y-3">
        <p>Finish or discard the bank import for {account.name} first. Nothing will be imported or deleted until you do.</p>
        <p>
          <a className="underline underline-offset-2" href="/upload">
            Go to the bank import
          </a>
        </p>
      </div>
    )
    footer = (
      <Button type="button" disabled={busy} onClick={onCancel}>
        Done
      </Button>
    )
  } else if (state?.kind === 'delete' && account) {
    title = `Delete ${account.name}?`
    if (state.phase === 'loading') {
      body = <p>Checking what depends on this account…</p>
      footer = (
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      )
    } else if (state.phase === 'error') {
      body = (
        <div className="space-y-2">
          <p>{state.error ?? 'Could not check what depends on this account.'}</p>
          <p>The account has not been deleted.</p>
        </div>
      )
      footer = (
        <>
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" disabled={busy} onClick={() => onRetryReview(account)}>
            Retry
          </Button>
        </>
      )
    } else if (state.review) {
      const review = state.review
      const blocked = review.blockers.length > 0
      if (blocked) {
        body = (
          <div className="space-y-2">
            <p>{blockerSentence(review.name, review.blockers)}</p>
            {!archived && (
              <p>
                Archiving instead hides it from new entries and imports; its transactions still appear in reports.
              </p>
            )}
          </div>
        )
        footer = archived ? (
          <Button type="button" disabled={busy} onClick={onCancel}>
            Done
          </Button>
        ) : (
          <>
            <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
            <Button type="button" disabled={busy} onClick={() => onArchive(account, review.updatedAt)}>
              {busy ? 'Archiving…' : 'Archive instead'}
            </Button>
          </>
        )
      } else {
        body = (
          <div className="space-y-2">
            <p>
              Permanently delete {review.name} at {account.institution.name}? This can&apos;t be undone.
            </p>
            <p className="text-xs text-muted-foreground">
              {account.institution.name} · {account.type.replace(/_/g, ' ')} · {account.currency}
            </p>
          </div>
        )
        footer = (
          <>
            <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => onDelete(account, review.updatedAt)}>
              {busy ? 'Deleting…' : 'Delete account'}
            </Button>
          </>
        )
      }
    }
  }

  const inner = (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="sr-only">{title}</DialogDescription>
      </DialogHeader>
      {notice && (
        <p className="text-sm text-muted-foreground" role="status">
          {notice}
        </p>
      )}
      {body}
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      {footer && <DialogFooter>{footer}</DialogFooter>}
    </>
  )

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close(next)
      }}
    >
      <DialogContent>
        {state?.kind === 'rename' ? (
          <form className="space-y-4" onSubmit={submitRename}>
            {inner}
          </form>
        ) : (
          <div className="space-y-4">{inner}</div>
        )}
      </DialogContent>
    </Dialog>
  )
}
