import { assignmentName, canAssignProject, isBuiltIn, type AssignmentProject } from '@/lib/assignments'
import type { BusinessType } from '@/lib/business-type'
import { getTerminology } from '@/lib/terminology'

/** Render inside the caller's native select: keep keyboard, mobile, and cell-edit behaviour. */
export function AssignmentOptions({ projects, businessType, value, emptyLabel }: {
  projects: AssignmentProject[]
  businessType: BusinessType | null
  value?: string | null
  emptyLabel?: string
}) {
  const allowed = projects.filter(p => canAssignProject(businessType, p))
  const named = allowed.filter(p => !isBuiltIn(p.accountingRole))
  const special = allowed.filter(p => isBuiltIn(p.accountingRole))
  const previous = projects.find(p => p.id === value)
  return <>
    <option value="">{emptyLabel ?? (businessType === 'personal' ? 'No project' : 'Unassigned')}</option>
    {value && !allowed.some(p => p.id === value) && (
      <option disabled value={value}>{previous ? assignmentName(previous) : 'Unavailable assignment'}</option>
    )}
    {named.length > 0 && <optgroup label={getTerminology(businessType)?.sidebarSectionLabel ?? 'Projects'}>
      {named.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </optgroup>}
    {special.length > 0 && <optgroup label="Other assignments">
      {special.map(p => <option key={p.id} value={p.id}>{p.accountingRole === 'PERSONAL'
        ? `Mark as personal · ${p.name}` : assignmentName(p)}</option>)}
    </optgroup>}
  </>
}
