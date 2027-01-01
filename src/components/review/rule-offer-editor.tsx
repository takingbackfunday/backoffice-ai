import Link from 'next/link'
import { useEffect, useState } from 'react'
import { z } from 'zod'
import { DescriptionVariants } from '@/components/rules/description-variants'
import { cleanVariants, validateVariants } from '@/components/transactions/rows/payee-rule-model'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import { button, field, primary } from './styles'

export type OfferDraft = { priority: number } & (
  { keyword: string } | { payeeId: string; variants: string[] }
)

const choices = z.array(z.object({ id: z.string().min(1), name: z.string() }))

/** Keep unsent edits separate from the last preview and its exact retry body. */
export function RuleOfferEditor({ draft, startWithPayee, rulesHref, onPreview, onCancel }: {
  draft: OfferDraft
  startWithPayee: boolean
  rulesHref: string
  onPreview: (draft: OfferDraft) => void
  onCancel?: () => void
}) {
  const [usePayee, setUsePayee] = useState(startWithPayee || 'payeeId' in draft)
  const [payeeId, setPayeeId] = useState('payeeId' in draft ? draft.payeeId : '')
  const [variants, setVariants] = useState('variants' in draft ? draft.variants : [draft.keyword])
  const [priority, setPriority] = useState(String(draft.priority))
  const [payees, setPayees] = useState<z.infer<typeof choices> | null>(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!usePayee || payees) return
    let active = true
    reviewRequest('/api/payees', choices)
      .then(rows => { if (active) setPayees(rows) })
      .catch(err => { if (active) setLoadError(reviewError(err)) })
    return () => { active = false }
  }, [usePayee, payees, attempt])

  function preview() {
    const n = Number(priority)
    const keyword = variants[0].trim()
    if (usePayee) {
      if (!payees?.some(row => row.id === payeeId)) return setError('Choose an existing Payee.')
      const message = validateVariants(variants)
      if (message) return setError(message)
    } else if (!keyword || keyword.length > 120) {
      return setError('Keyword must be between 1 and 120 characters.')
    }
    if (!Number.isInteger(n) || n < 1 || n > 99) {
      return setError('Priority must be a whole number between 1 and 99.')
    }
    onPreview(usePayee ? { priority: n, payeeId, variants: cleanVariants(variants) } : { priority: n, keyword })
  }

  return (
    <div className="space-y-3 rounded-lg border bg-background p-3" onChange={() => setError('')}>
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={usePayee}
          onChange={event => { setLoadError(''); setUsePayee(event.target.checked) }} />
        Also set a Payee on future imports
      </label>
      {usePayee ? (
        <>
          <label className="block font-medium">
            Payee
            <select className={field} value={payeeId} disabled={!payees?.length} onChange={event => setPayeeId(event.target.value)}>
              <option value="">{payees || loadError ? 'Choose a Payee' : 'Loading Payees…'}</option>
              {payees?.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select>
          </label>
          {loadError && <p role="alert">{loadError} <button type="button" className="underline"
            onClick={() => { setLoadError(''); setAttempt(n => n + 1) }}>Retry Payees</button></p>}
          {payees?.length === 0 && <p>No saved Payees. You can still save a category rule.</p>}
          <DescriptionVariants variants={variants} onChange={values => { setVariants(values); setError('') }} />
          <p className="text-muted-foreground">Use specific merchant text, at least four characters each. Every selected entry must match at least one variant.</p>
        </>
      ) : (
        <label className="block font-medium">Description contains
          <input className={field} value={variants[0]} onChange={event => setVariants([event.target.value, ...variants.slice(1)])} />
        </label>
      )}
      <label className="block font-medium">Priority (1–99)
        <input className={field} type="number" min={1} max={99} value={priority}
          onChange={event => setPriority(event.target.value)} />
      </label>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} onClick={preview}>Preview updated rule</button>
        {onCancel && <button type="button" className={button} onClick={onCancel}>Cancel edit</button>}
      </div>
      <p>Need a more complex rule? <Link className="underline" href={rulesHref}>Edit in Rules</Link></p>
    </div>
  )
}
