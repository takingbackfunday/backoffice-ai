import { describe, expect, it } from 'vitest'
import { assignmentLabel, getEntityLabel, getTerminology, getVendorLabel } from '@/lib/terminology'

describe('terminology (T30)', () => {
  it('uses the owner terminology only for an unambiguous list', () => {
    expect(assignmentLabel('property', [{ type: 'PROPERTY' }])).toBe('Property')
    expect(assignmentLabel('freelance', [])).toBe('Client')
    expect(assignmentLabel('personal', [{ type: 'OTHER' }])).toBe('Project')
    expect(assignmentLabel('personal', [{ type: 'OTHER' }, { type: 'CLIENT' }])).toBe('Assigned to')
    expect(assignmentLabel('property', [{ type: 'PROPERTY' }, { type: 'OTHER', accountingRole: 'SHARED_OVERHEAD' }])).toBe('Assigned to')
    expect(assignmentLabel(null, [])).toBe('Assigned to')
    expect(getEntityLabel('OTHER', 'property', 'PERSONAL')).toBe('Personal')
    expect(getEntityLabel('OTHER', 'property', 'UNATTRIBUTED')).toBe('Unassigned')
  })
  it('has no legacy both mode and does not default null to personal', () => {
    expect(getTerminology(null)).toBeNull()
    expect(getTerminology(undefined)).toBeNull()
    expect(getTerminology('freelance')?.sidebarSectionLabel).toBe('Clients')
    expect(getTerminology('property')?.sidebarSectionLabel).toBe('Properties')
    expect(getTerminology('personal')?.sidebarSectionLabel).toBe('Projects')
    // 'both' is not a valid type at runtime.
    expect(getTerminology('both' as never)).toBeNull()
  })

  it('labels entities from workspace type with business context', () => {
    expect(getEntityLabel('CLIENT', 'freelance')).toBe('Client')
    expect(getEntityLabel('PROPERTY')).toBe('Property')
    expect(getEntityLabel('OTHER', 'personal')).toBe('Project')
    expect(getEntityLabel('OTHER', 'property')).toBe('Overhead')
    expect(getVendorLabel('CLIENT')).toBe('Subcontractor')
    expect(getVendorLabel('OTHER')).toBe('Vendor')
  })
})
