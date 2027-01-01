'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  MAX_VARIANT_LENGTH,
  buildPreviewRequest,
  buildSaveRequest,
  defaultDateWindow,
  isPreviewExpired,
  newUuid,
  parsePreviewResponse,
  parseSaveResponse,
  validatePriority,
  validateScope,
  validateVariants,
  type PayeeRulePreview,
  type PayeeRuleSaveRequest,
} from './payee-rule-model'
import { PayeeRuleComparison } from './payee-rule-comparison'
import { DescriptionVariants } from '@/components/rules/description-variants'

const inputCls = 'border border-input rounded px-2 py-1 text-xs bg-background text-foreground disabled:opacity-60'
const btnPrimaryCls = 'rounded bg-[#534AB7] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#4338ca] disabled:opacity-50'
const btnSecondaryCls = 'rounded border border-[#534AB7]/40 bg-white px-2.5 py-1.5 text-xs font-medium text-[#3C3489] hover:bg-[#EEEDFE] disabled:opacity-50'

export function PayeeRulePanel({
  payeeId,
  payeeName,
  categoryId,
  categoryName,
  initialDescription,
  defaultAccountId,
  defaultDate,
  accounts,
  onClose,
  onSaved,
}: {
  payeeId: string
  payeeName: string | null
  categoryId: string | null
  categoryName?: string | null
  initialDescription: string
  defaultAccountId?: string
  defaultDate?: string
  accounts: { id: string; name: string }[]
  onClose: () => void
  onSaved?: () => void
}) {
  const [draftId] = useState(() => newUuid())
  const [variants, setVariants] = useState(() => [
    initialDescription.trim().slice(0, MAX_VARIANT_LENGTH).replace(/[\uD800-\uDBFF]$/, '').trimEnd(),
  ])
  const [includeCategory, setIncludeCategory] = useState(!!categoryId)
  const [priorityText, setPriorityText] = useState('50')
  const [accountId, setAccountId] = useState(() => defaultAccountId || accounts[0]?.id || '')
  const initialWindow = useMemo(() => defaultDateWindow(defaultDate), [defaultDate])
  const [dateFrom, setDateFrom] = useState(initialWindow.dateFrom)
  const [dateTo, setDateTo] = useState(initialWindow.dateTo)

  const [preview, setPreview] = useState<PayeeRulePreview | null>(null)
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [retryableSave, setRetryableSave] = useState(false)
  const [success, setSuccess] = useState<{ ruleId: string; replayed: boolean; historicalRowsChanged: number } | null>(null)

  const seqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  /** Exact serialized save body — reused verbatim for retries so requestId never changes mid-save. */
  const saveBodyTextRef = useRef<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const onCloseRef = useRef(onClose)
  const onSavedRef = useRef(onSaved)
  onCloseRef.current = onClose
  onSavedRef.current = onSaved

  useEffect(() => {
    return () => {
      seqRef.current += 1
      abortRef.current?.abort()
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const scope = useMemo(() => ({ accountIds: accountId ? [accountId] : [], dateFrom, dateTo }), [accountId, dateFrom, dateTo])
  const variantsError = validateVariants(variants)
  const priorityError = validatePriority(priorityText)
  const scopeError = validateScope(scope)
  const formError = variantsError ?? priorityError ?? scopeError
  const expired = preview ? isPreviewExpired(preview.expiresAt) : false
  const inputsLocked = busy === 'save' || retryableSave || Boolean(success)
  const displayPayee = preview?.payeeName ?? payeeName ?? payeeId

  function invalidatePreview() {
    seqRef.current += 1
    abortRef.current?.abort()
    setBusy(null)
    saveBodyTextRef.current = null
    setPreview(null)
    setError(null)
    setConflict(null)
    setRetryableSave(false)
  }

  async function readJson(res: Response): Promise<Record<string, unknown>> {
    try {
      const body: unknown = await res.json()
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        return body as Record<string, unknown>
      }
    } catch {
      // Non-JSON body — fall through to status-based message.
    }
    return {}
  }

  async function runPreview() {
    if (formError || busy === 'save' || success) return
    const seq = ++seqRef.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setBusy('preview')
    setError(null)
    setConflict(null)
    setRetryableSave(false)
    setPreview(null)
    saveBodyTextRef.current = null

    const body = buildPreviewRequest({ draftId, payeeId, categoryId: includeCategory ? categoryId : null, variants, priorityText, scope })
    try {
      const res = await fetch('/api/rules/payee', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      const json = await readJson(res)
      if (seq !== seqRef.current || controller.signal.aborted) return
      if (!res.ok) {
        throw new Error(typeof json.error === 'string' && json.error ? json.error : `Preview failed (HTTP ${res.status}).`)
      }
      const parsed = parsePreviewResponse(json)
      if (!parsed) throw new Error('Unexpected preview response — please try again.')
      if (seq !== seqRef.current || controller.signal.aborted) return

      const savePayload: PayeeRuleSaveRequest = buildSaveRequest(body, parsed, newUuid())
      saveBodyTextRef.current = JSON.stringify(savePayload)
      setPreview(parsed)
    } catch (err) {
      if (controller.signal.aborted || seq !== seqRef.current) return
      setError(err instanceof Error && err.name !== 'AbortError'
        ? err.message
        : 'Could not reach the preview service. Check your connection and try again.')
    } finally {
      if (seq === seqRef.current) setBusy(null)
    }
  }

  async function runSave() {
    if (!preview || busy || success) return
    if (!retryableSave && isPreviewExpired(preview.expiresAt)) {
      invalidatePreview()
      setError('This preview expired. Run Preview again to get fresh impact before saving.')
      return
    }
    const bodyText = saveBodyTextRef.current
    if (!bodyText) return

    const seq = ++seqRef.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setBusy('save')
    setError(null)
    setConflict(null)
    try {
      // Always send the exact prebuilt body (same requestId & previewHash) on every retry.
      const res = await fetch('/api/rules/payee', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bodyText,
        signal: controller.signal,
      })
      const json = await readJson(res)
      if (seq !== seqRef.current || controller.signal.aborted) return

      if (!res.ok) {
        const message = typeof json.error === 'string' && json.error ? json.error : `Save failed (HTTP ${res.status}).`
        if (res.status < 500 && res.status !== 408 && res.status !== 429) {
          invalidatePreview()
          if (res.status === 409 && !json.checkRules) setConflict(message)
          else setError(json.checkRules ? `${message} Close this panel and check Rules before trying again.` : message)
          return
        }
        setRetryableSave(true)
        setError(`${message} Retry to check the result without saving twice.`)
        return
      }
      const saved = parseSaveResponse(json)
      if (!saved) {
        setRetryableSave(true)
        setError('Unexpected save response. Retry safely with the same request ID to confirm the result.')
        return
      }

      saveBodyTextRef.current = null
      setPreview(null)
      setRetryableSave(false)
      setSuccess(saved)
      onSavedRef.current?.()
      timerRef.current = setTimeout(() => onCloseRef.current(), 2000)
    } catch {
      if (controller.signal.aborted || seq !== seqRef.current) return
      setRetryableSave(true)
      setError('Could not confirm the save. Retry the same request to check the result without saving twice.')
    } finally {
      if (seq === seqRef.current) setBusy(null)
    }
  }

  const accountOptions = accounts.some(a => a.id === accountId) || !accountId
    ? accounts
    : [{ id: accountId, name: accountId }, ...accounts]

  return (
    <div className="space-y-3 text-xs text-foreground">
      <div className="rounded border border-[#534AB7]/20 bg-white/80 p-2.5 space-y-1">
        <p className="font-medium text-[#3C3489]">
          Payee rule for {displayPayee}: matches Description containing any variant below (OR).
        </p>
        <p className="text-muted-foreground">
          When this rule wins, it suggests Payee {displayPayee}
          {categoryId && includeCategory ? ` and category ${preview?.categoryName ?? categoryName ?? categoryId}` : ''} on <strong>future imports on all accounts</strong>.
          {' '}Description is never changed and historical rows are never rewritten.
          Scope filters below only select the preview sample — they do not limit which future imports the rule applies to.
        </p>
      </div>

      <DescriptionVariants variants={variants} disabled={inputsLocked}
        shortened={initialDescription.trim().length > MAX_VARIANT_LENGTH}
        onChange={values => { invalidatePreview(); setVariants(values) }} />

      <fieldset disabled={inputsLocked} className="flex flex-wrap items-end gap-3">
        <div className="space-y-0.5">
          <label className="block" htmlFor="payee-rule-priority">Priority (1–99)</label>
          <input
            id="payee-rule-priority"
            type="number"
            min={1}
            max={99}
            step={1}
            value={priorityText}
            onChange={e => { invalidatePreview(); setPriorityText(e.target.value) }}
            className={`${inputCls} w-20`}
          />
        </div>
        <div className="space-y-0.5">
          <label className="block" htmlFor="payee-rule-account">Preview sample account</label>
          <select
            id="payee-rule-account"
            value={accountId}
            onChange={e => { invalidatePreview(); setAccountId(e.target.value) }}
            className={inputCls}
          >
            {accountOptions.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
        <div className="space-y-0.5">
          <label className="block" htmlFor="payee-rule-from">Sample from</label>
          <input
            id="payee-rule-from"
            type="date"
            value={dateFrom}
            onChange={e => { invalidatePreview(); setDateFrom(e.target.value) }}
            className={inputCls}
          />
        </div>
        <div className="space-y-0.5">
          <label className="block" htmlFor="payee-rule-to">Sample to</label>
          <input
            id="payee-rule-to"
            type="date"
            value={dateTo}
            onChange={e => { invalidatePreview(); setDateTo(e.target.value) }}
            className={inputCls}
          />
        </div>
        {categoryId && (
          <label className="pb-1">
            <input type="checkbox" checked={includeCategory}
              onChange={e => { invalidatePreview(); setIncludeCategory(e.target.checked) }} />
            {' '}Also set category: {preview?.categoryName ?? categoryName ?? categoryId}
          </label>
        )}
      </fieldset>
      {(priorityError || scopeError) && (
        <p className="text-red-700" role="status">{priorityError ?? scopeError}</p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void runPreview()}
          disabled={busy !== null || Boolean(formError) || inputsLocked}
          className={btnSecondaryCls}
        >
          {busy === 'preview' ? 'Previewing…' : preview ? 'Refresh preview' : 'Preview rule'}
        </button>
        {preview && (
          <button
            type="button"
            onClick={() => void runSave()}
            disabled={busy !== null || (expired && !retryableSave)}
            className={btnPrimaryCls}
          >
            {busy === 'save' ? 'Saving…' : retryableSave ? 'Retry exact save' : 'Confirm & save rule'}
          </button>
        )}
        <span className="text-[11px] text-muted-foreground">No rule is saved until you preview and confirm.</span>
      </div>

      {error && (
        <div role="alert" className="rounded border border-red-300 bg-red-50 p-2 text-red-800">
          {error}
        </div>
      )}

      {conflict && (
        <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-2 text-amber-900 space-y-1.5">
          <p>{conflict}</p>
          <button
            type="button"
            onClick={() => void runPreview()}
            disabled={busy !== null}
            className={btnSecondaryCls}
          >
            Refresh preview with current form
          </button>
        </div>
      )}

      {preview && <PayeeRuleComparison preview={preview} expired={expired && !retryableSave} />}

      {success && (
        <div role="status" className="rounded border border-emerald-300 bg-emerald-50 p-3 text-emerald-900 space-y-1">
          <p className="font-medium">
            Payee rule saved{success.replayed ? ' (confirmed from earlier request — no duplicate created)' : ''}.
          </p>
          <p>
            Applies to future imports on all accounts. Description and historical rows unchanged ({success.historicalRowsChanged} historical rows changed).
            Closing…
          </p>
          <button type="button" onClick={onClose} className="underline font-medium">Close now</button>
        </div>
      )}
    </div>
  )
}
