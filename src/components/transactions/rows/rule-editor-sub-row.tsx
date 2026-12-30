'use client'

import React, { useState } from 'react'
import type { Project } from '@/generated/prisma/client'
import type { CategoryGroup, Payee } from '@/components/rules/rule-types'
import { RuleEditor } from '@/components/rules/rule-editor'
import type { MakeRuleSnapType } from '../hooks/make-rule-snap'
import { PayeeRulePanel } from './payee-rule-panel'

/** Sub-row under an edited row that turns the change into a saved rule. */
export function RuleEditorSubRow({
  makeRuleSnap,
  projects,
  payees,
  accounts,
  categoryGroups,
  accountId,
  date,
  onClose,
  onApplyComplete,
}: {
  makeRuleSnap: MakeRuleSnapType
  projects: Project[]
  payees: Payee[]
  accounts: { id: string; name: string }[]
  categoryGroups: CategoryGroup[]
  /** Row's account ID — default scope for the simplified Payee rule preview sample. */
  accountId?: string
  /** Row's transaction date (ISO) — centers the default preview date window. */
  date?: string
  onClose: () => void
  onApplyComplete: () => void
}) {
  const hasRealPayee = Boolean(makeRuleSnap.payeeId && makeRuleSnap.payeeId.trim())
  // Payee edits default to the simplified future Payee rule; category-only edits keep the advanced editor.
  const [useAdvanced, setUseAdvanced] = useState(!hasRealPayee)

  return (
    <tr className="border-t border-[#534AB7]/15 bg-[#EEEDFE]/20">
      <td colSpan={13} className="px-4 py-3">
        <div className="flex items-center gap-2 mb-2">
          <span className="text-[11px]">💡</span>
          <span className="text-xs font-medium text-[#3C3489]">
            {hasRealPayee && !useAdvanced ? 'New Payee rule from this change' : 'New rule from this change'}
          </span>
          {hasRealPayee && (
            <button
              type="button"
              onClick={() => setUseAdvanced(prev => !prev)}
              className="ml-auto rounded border border-[#534AB7]/30 px-2 py-0.5 text-[11px] text-[#3C3489] hover:bg-white"
            >
              {useAdvanced ? 'Back to simplified payee rule' : 'Switch to advanced editor'}
            </button>
          )}
          <button
            onClick={onClose}
            className={`${hasRealPayee ? '' : 'ml-auto '}text-muted-foreground hover:text-foreground leading-none text-sm`}
            aria-label="Dismiss"
          >✕</button>
        </div>
        {hasRealPayee && !useAdvanced && makeRuleSnap.payeeId ? (
          <PayeeRulePanel
            payeeId={makeRuleSnap.payeeId}
            payeeName={makeRuleSnap.payeeName ?? payees.find(p => p.id === makeRuleSnap.payeeId)?.name ?? null}
            categoryId={makeRuleSnap.categoryId ?? null}
            categoryName={makeRuleSnap.categoryName ?? null}
            initialDescription={makeRuleSnap.description}
            defaultAccountId={accountId}
            defaultDate={date}
            accounts={accounts}
            onClose={onClose}
            onSaved={onApplyComplete}
          />
        ) : (
          <RuleEditor
            projects={projects}
            payees={payees}
            accounts={accounts}
            categoryGroups={categoryGroups}
            editingRule={{
              id: '',
              name: '',
              priority: 50,
              categoryName: makeRuleSnap.categoryName ?? '',
              categoryId: makeRuleSnap.categoryId ?? null,
              categoryRef: null,
              payeeId: makeRuleSnap.payeeId ?? null,
              payee: makeRuleSnap.payeeName ? { id: makeRuleSnap.payeeId ?? '', name: makeRuleSnap.payeeName } : null,
              projectId: null,
              project: null,
              conditions: { all: [{ field: 'description', operator: 'contains', value: makeRuleSnap.description }] },
              isActive: true,
            }}
            onSave={onClose}
            onCancel={onClose}
            showSaveAndApply={true}
            onApplyComplete={onApplyComplete}
          />
        )}
      </td>
    </tr>
  )
}
