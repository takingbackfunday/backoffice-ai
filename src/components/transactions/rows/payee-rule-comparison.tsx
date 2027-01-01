import { formatActionChangeFields, type PayeeRulePreview } from './payee-rule-model'
import { ImportImpact } from '@/components/rules/description-variants'

export function PayeeRuleComparison({ preview, expired }: { preview: PayeeRulePreview; expired: boolean }) {
  const { impact } = preview
  const fields = formatActionChangeFields(impact.actionChangeByField)
  return (
    <section aria-label="Rule preview impact" aria-live="polite" className="space-y-2 rounded border bg-background p-3">
      <h4 className="font-semibold">
        {preview.ruleName} → Payee {preview.payeeName}
        {preview.categoryName ? ` · Category ${preview.categoryName}` : ''}
      </h4>
      <p>
        This sample uses current descriptions and notes without linked Payees or tags.
        Future bank text may differ.
      </p>
      <ImportImpact {...impact} />
      {fields && <p>Changed fields in this sample: {fields}.</p>}
      {impact.competingRules.length > 0 && (
        <ul className="list-disc pl-4" aria-label="Earlier winning rules">
          {impact.competingRules.map(rule => (
            <li key={rule.ruleId}>
              <strong>{rule.ruleName}</strong> · priority {rule.priority} · {rule.count} shadowed
            </li>
          ))}
        </ul>
      )}
      {impact.competingRulesTruncated && <p>More competing rules are not shown.</p>}
      <p className="text-muted-foreground">
        {expired ? 'Preview expired — refresh before saving.' : `Preview expires ${new Date(preview.expiresAt).toLocaleTimeString()}.`}
      </p>
    </section>
  )
}
