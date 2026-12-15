'use client'

import { useAssignmentLabel, useAssignmentType } from '@/components/assignment-label'
import { AssignmentOptions } from '@/components/assignment-options'
import { getTerminology } from '@/lib/terminology'
import { useEffect, useRef } from 'react'
import type { Workspace } from '@/generated/prisma/client'

export function WorkspaceCell({
  value,
  projects,
  onCommit,
  onCancel,
  autoFocus = false,
}: {
  value: string | null
  projects: Workspace[]
  onCommit: (v: string | null) => void
  onCancel: () => void
  autoFocus?: boolean
}) {
  const assignment = useAssignmentLabel()
  const businessType = useAssignmentType()
  const terms = getTerminology(businessType)
  const ref = useRef<HTMLSelectElement>(null)

  useEffect(() => { if (autoFocus) ref.current?.focus() }, [])

  return (
    <select
      ref={ref}
      value={value ?? ''}
      onChange={(e) => {
        if (e.target.value === '__new__' && terms) {
          window.open(terms.addHref, '_blank', 'noopener,noreferrer')
          return
        }
        const scrollY = window.scrollY
        onCommit(e.target.value || null)
        requestAnimationFrame(() => { window.scrollTo({ top: scrollY, behavior: 'instant' }) })
      }}
      onKeyDown={(e) => { if (e.key === 'Escape') onCancel() }}
      className="min-h-11 w-full rounded border border-blue-400 bg-white px-1 text-sm outline-none focus:ring-1 focus:ring-blue-400"
      aria-label={assignment}
    >
      <AssignmentOptions businessType={businessType} projects={projects} value={value} />
      {terms && <option value="__new__">{`+ Add ${terms.entitySingular}`}</option>}
    </select>
  )
}
