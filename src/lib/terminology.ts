export type BusinessType = 'freelance' | 'property' | 'personal'

export interface TerminologySet {
  sidebarSectionLabel: string
  hubLabel: string
  hubIcon: string
  hubHref: string
  addLabel: string
  addHref: string
  hubPageTitle: string
  hubPageSubtitle: string
  entitySingular: string
  entityPlural: string
}

const TERM_MAP: Record<BusinessType, TerminologySet> = {
  freelance: {
    sidebarSectionLabel: 'Clients',
    hubLabel: 'Client Hub',
    hubIcon: '🎯',
    hubHref: '/studio',
    addLabel: 'Add client',
    addHref: '/projects/new?type=CLIENT',
    hubPageTitle: 'Client Hub',
    hubPageSubtitle: 'Overview of your clients, jobs, and invoices',
    entitySingular: 'client',
    entityPlural: 'clients',
  },
  property: {
    sidebarSectionLabel: 'Properties',
    hubLabel: 'Properties',
    hubIcon: '🏘️',
    hubHref: '/portfolio',
    addLabel: 'Add property',
    addHref: '/projects/new?type=PROPERTY',
    hubPageTitle: 'Properties',
    hubPageSubtitle: 'Manage your rental properties, units, and tenants',
    entitySingular: 'property',
    entityPlural: 'properties',
  },
  personal: {
    sidebarSectionLabel: 'Projects',
    hubLabel: 'Projects',
    hubIcon: '📁',
    hubHref: '/projects',
    addLabel: 'Add project',
    addHref: '/projects/new?type=OTHER',
    hubPageTitle: 'Projects',
    hubPageSubtitle: 'Organize your finances by project',
    entitySingular: 'project',
    entityPlural: 'projects',
  },
}

/** Null/unresolved owners get no type-specific terminology (never defaults to personal). */
export function getTerminology(bt: BusinessType | null | undefined): TerminologySet | null {
  if (!bt) return null
  return TERM_MAP[bt] ?? null
}

export function getEntityLabel(workspaceType: string, bt?: BusinessType | null, role?: string): string {
  if (role === 'PERSONAL') return 'Personal'
  if (role === 'SHARED_OVERHEAD') return 'Overhead'
  if (role === 'UNATTRIBUTED') return 'Unassigned'
  if (workspaceType === 'CLIENT') return 'Client'
  if (workspaceType === 'PROPERTY') return 'Property'
  if (bt === 'personal') return 'Project'
  return 'Overhead'
}

export function assignmentLabel(
  bt: BusinessType | null | undefined,
  projects: readonly { type: string; accountingRole?: string }[],
): string {
  const terms = getTerminology(bt)
  if (!terms) return 'Assigned to'
  const label = terms.entitySingular[0].toUpperCase() + terms.entitySingular.slice(1)
  return projects.every(p => getEntityLabel(p.type, bt, p.accountingRole) === label)
    ? label : 'Assigned to'
}

export function getVendorLabel(workspaceType: string): string {
  if (workspaceType === 'CLIENT') return 'Subcontractor'
  return 'Vendor'
}
