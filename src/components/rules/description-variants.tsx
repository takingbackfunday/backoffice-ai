import { useId } from 'react'
import { MAX_VARIANTS, validateVariants } from '../transactions/rows/payee-rule-model'

export function DescriptionVariants({ variants, onChange, disabled, shortened }: {
  variants: string[]
  onChange: (values: string[]) => void
  disabled?: boolean
  shortened?: boolean
}) {
  const prefix = useId()
  const error = validateVariants(variants)
  return (
    <fieldset disabled={disabled} className="space-y-1.5">
      <legend className="font-medium">Description contains variants (1–10, OR)</legend>
      {shortened && <p>The first variant was shortened to fit. Check the text before previewing.</p>}
      {variants.map((value, index) => (
        <div key={index} className="flex items-center gap-2">
          <label className="sr-only" htmlFor={`${prefix}-${index}`}>{`Description variant ${index + 1}`}</label>
          <input id={`${prefix}-${index}`} type="text" value={value}
            onChange={e => onChange(variants.map((v, i) => i === index ? e.target.value : v))}
            className="min-w-0 flex-1 rounded border border-input bg-background px-2 py-1 text-foreground disabled:opacity-60"
            placeholder={`Variant ${index + 1} (e.g. merchant name fragment)`} />
          <button type="button" disabled={variants.length <= 1} aria-label={`Remove variant ${index + 1}`}
            onClick={() => onChange(variants.filter((_, i) => i !== index))}
            className="rounded border px-2 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-40">
            Remove
          </button>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => onChange([...variants, ''])} disabled={variants.length >= MAX_VARIANTS}
          className="underline disabled:opacity-40">
          + Add variant ({variants.length}/{MAX_VARIANTS})
        </button>
        <span className="text-xs text-muted-foreground">Trimmed, non-blank, distinct ignoring case, max 200 characters.</span>
      </div>
      {error && <p className="text-destructive" role="status">{error}</p>}
    </fieldset>
  )
}

export function ImportImpact({ evaluatedCount, matches, wins, actionChanges }: {
  evaluatedCount: number; matches: number; wins: number; actionChanges?: number
}) {
  const counts = [
    ['Evaluated', evaluatedCount], ['Matches', matches], ['Wins', wins], ['Shadowed', matches - wins],
    ...(actionChanges === undefined ? [] : [['Action changes', actionChanges]]),
  ]
  return (
    <>
      <dl className={`grid grid-cols-2 gap-2 rounded bg-muted p-2 text-center ${actionChanges === undefined ? 'sm:grid-cols-4' : 'sm:grid-cols-5'}`}>
        {counts.map(([label, count]) => (
          <div key={label}><dt>{label}</dt><dd className="font-semibold">{count}</dd></div>
        ))}
      </dl>
      <p>
        The first matching rule wins. Lower priority numbers run first. Earlier rules can
        shadow this one, including on a tie. Rule actions are not merged: a new winner
        replaces the entire previous action, including any category, assignment, notes or tags.
      </p>
    </>
  )
}
