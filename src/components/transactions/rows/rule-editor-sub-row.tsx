'use client'

import React from 'react'
import type { Workspace } from '@/generated/prisma/client'
import type { CategoryGroup, Payee } from '@/components/rules/rule-types'
import { RuleEditor } from '@/components/rules/rule-editor'
import type { MakeRuleSnapType } from '../hooks/make-rule-snap'

/** Sub-row under an edited row that turns the change into a saved rule. */
export function RuleEditorSubRow({
  makeRuleSnap,
  projects,
  payees,
  accounts,
  categoryGroups,
  onClose,
  onApplyComplete,
}: {
  makeRuleSnap: MakeRuleSnapType
  projects: Workspace[]
  payees: Payee[]
  accounts: { id: string; name: string }[]
  categoryGroups: CategoryGroup[]
  onClose: () => void
  onApplyComplete: () => void
}) {
  return (
    <tr className="border-t border-[#534AB7]/15 bg-[#EEEDFE]/20">
      <td colSpan={13} className="px-4 py-3">
        <div className="flex items-center gap-2 mb-2">
          <span className="text-[11px]">💡</span>
          <span className="text-xs font-medium text-[#3C3489]">New rule from this change</span>
          <button
            onClick={onClose}
            className="ml-auto text-muted-foreground hover:text-foreground leading-none text-sm"
            aria-label="Dismiss"
          >✕</button>
        </div>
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
            workspace: null,
            conditions: { all: [{ field: 'description', operator: 'contains', value: makeRuleSnap.description }] },
            isActive: true,
          }}
          onSave={onClose}
          onCancel={onClose}
          showSaveAndApply={true}
          onApplyComplete={onApplyComplete}
        />
      </td>
    </tr>
  )
}
