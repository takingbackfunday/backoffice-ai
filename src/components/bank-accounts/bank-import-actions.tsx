'use client'

import { useState } from 'react'
import { BankImportButton } from '@/components/bank-import/bank-import-button'
import { ConfirmDialog } from '@/components/upload/confirm-dialog'
import { resolveBankKey } from '@/lib/bank-import/banks'
import type { AccountData } from './bank-accounts-client'

type ForgetKind = 'profiles' | 'playbooks'

export function BankAccountImportActions({ account }: { account: AccountData }) {
  const [notice, setNotice] = useState<string | null>(null)
  const [forgetKind, setForgetKind] = useState<ForgetKind | null>(null)
  const [forgetting, setForgetting] = useState(false)
  const [forgetError, setForgetError] = useState<string | null>(null)
  const bankKey = resolveBankKey(account.institution.name)
  if (!bankKey || account.archivedAt !== null) return null
  const supportedBankKey = bankKey
  const bankName = account.institution.name

  async function forget() {
    if (!forgetKind || forgetting) return
    const kind = forgetKind
    const subject = kind === 'profiles' ? 'remembered bank browser' : 'saved export flow'
    setForgetting(true)
    setForgetError(null)
    try {
      const response = await fetch(`/api/bank-import/${kind}?bankKey=${encodeURIComponent(supportedBankKey)}`, { method: 'DELETE' })
      const json = await response.json().catch(() => ({}))
      if (!response.ok || json.error) throw new Error(json.error ?? `Could not forget the ${subject} for ${bankName}.`)
      setNotice(
        kind === 'profiles'
          ? `Remembered browser for ${bankName} forgotten.`
          : `Saved export flow for ${bankName} forgotten.`,
      )
      setForgetKind(null)
    } catch (cause) {
      setForgetError(cause instanceof Error ? cause.message : `Could not forget the ${subject} for ${bankName}.`)
    } finally {
      setForgetting(false)
    }
  }

  const forgetSubject = forgetKind === 'profiles' ? 'remembered bank browser' : 'saved export flow'

  return (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
      <BankImportButton label="Fetch latest" initialAccountId={account.id} variant="outline" />
      <button
        type="button"
        className="text-xs text-muted-foreground underline-offset-2 hover:underline"
        onClick={() => {
          setForgetError(null)
          setForgetKind('profiles')
        }}
      >
        Forget remembered bank browser for {bankName}
      </button>
      <button
        type="button"
        className="text-xs text-muted-foreground underline-offset-2 hover:underline"
        onClick={() => {
          setForgetError(null)
          setForgetKind('playbooks')
        }}
      >
        Forget saved export flow for {bankName}
      </button>
      {notice && (
        <span className="w-full text-right text-xs text-muted-foreground" role="status">
          {notice}
        </span>
      )}
      <ConfirmDialog
        open={forgetKind !== null}
        title={`Forget ${bankName}'s ${forgetSubject}?`}
        body={`This only affects ${bankName} for all its accounts. Your accounts and transactions are not affected.`}
        confirmLabel={forgetting ? 'Forgetting…' : 'Forget'}
        cancelLabel="Cancel"
        destructive
        pending={forgetting}
        onCancel={() => {
          setForgetKind(null)
          setForgetError(null)
        }}
        onConfirm={() => void forget()}
      >
        {forgetError && (
          <p className="text-sm text-destructive" role="alert">
            {forgetError}
          </p>
        )}
      </ConfirmDialog>
    </div>
  )
}
