import { useState } from 'react'
import { ImportImpact } from '@/components/rules/description-variants'
import type { RuleOfferPreviewReady } from '@/lib/domain/review-schemas'
import { moneyText } from './format'

export function RuleOfferImpact({ preview, acknowledged, onAcknowledge, disabled, nameSingular }: {
  preview: RuleOfferPreviewReady
  acknowledged: boolean
  onAcknowledge: (value: boolean) => void
  disabled: boolean
  nameSingular: (name: string | null) => string
}) {
  const [showExcluded, setShowExcluded] = useState(false)
  const { excludedMatches, selectedCount, matchedSelectedCount, projectName } = preview
  const count = excludedMatches.length
  return (
    <>
      {preview.payee && preview.impact && (
        <div className="space-y-2">
          <p>If imported today · This Review is a sample, not a limit on future imports.</p>
          <ImportImpact {...preview.impact} />
        </div>
      )}
      <p>{matchedSelectedCount} of {selectedCount} selected {selectedCount === 1 ? 'entry' : 'entries'} would match.</p>
      {matchedSelectedCount < selectedCount && (
        <p role="alert" className="text-destructive">
          This rule would not match every selected entry, so it cannot be saved.
          Edit the keyword so it matches all {selectedCount} selected {selectedCount === 1 ? 'entry' : 'entries'}.
        </p>
      )}
      {count > 0 && (
        <div className="space-y-2">
          <p>
            Also matches {count} {count === 1 ? 'entry' : 'entries'} you excluded.{' '}
            <button type="button" className="underline" aria-expanded={showExcluded}
              onClick={() => setShowExcluded(open => !open)}>
              {showExcluded ? 'Hide' : 'Inspect'}
            </button>
          </p>
          {showExcluded && (
            <ul className="space-y-1 text-muted-foreground">
              {excludedMatches.map(match => (
                <li key={match.id}>
                  {match.date} · {match.description} · {moneyText(match.currency, match.amount)}
                </li>
              ))}
            </ul>
          )}
          <label className="flex min-h-11 cursor-pointer items-start gap-2">
            <input type="checkbox" className="mt-1 size-5 shrink-0" checked={acknowledged} disabled={disabled}
              onChange={event => onAcknowledge(event.target.checked)} />
            <span>
              I understand this rule would also apply to future imports like the {count} excluded
              {count === 1 ? ' entry' : ' entries'} above. Today’s exclusions stay unchanged.
            </span>
          </label>
        </div>
      )}
      {preview.displaced.map((item, index) => (
        <p key={`displaced-${index}`} className="text-muted-foreground">
          Would replace “{item.ruleName}”{item.categoryName ? ` (${item.categoryName})` : ''} on {item.count}
          {item.count === 1 ? ' example' : ' examples'}.
          {item.priority != null && <> Priority {item.priority}.</>}
          {item.payeeName && <> Previous Payee: {item.payeeName}.</>}
          {item.setsNotes && ' Its notes would no longer apply.'}
          {item.addsTags && ' Its tags would no longer apply.'}
          {item.changesProject && projectName ? (
            <> Its project would change from {item.projectName ?? `its current ${nameSingular(item.projectName)}`} to {projectName}.</>
          ) : item.changesProject ? (
            <> Its project would change{item.projectName ? ` from ${item.projectName}` : ''}.</>
          ) : item.losesProject && (
            <> Its project assignment would no longer apply{item.projectName ? ` (${item.projectName})` : ''}.</>
          )}
        </p>
      ))}
      {preview.competing.map((item, index) => (
        <p key={`competing-${index}`} className="text-muted-foreground">
          Competing rule “{item.ruleName}” (priority {item.priority}) matches {item.count}
          {item.count === 1 ? ' entry' : ' entries'}.
        </p>
      ))}
      <p className="text-muted-foreground">
        The condition is description only, so renaming the payee does not change whether it matches.
        It applies across all accounts on future imports; entries you excluded today are not made exceptions.
      </p>
    </>
  )
}
