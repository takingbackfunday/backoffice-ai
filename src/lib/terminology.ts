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
    addLabel: 'Add Client',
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
    addLabel: 'Add Property',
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
    addLabel: 'Add Project',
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

export function getEntityLabel(workspaceType: string, bt?: BusinessType | null): string {
  if (workspaceType === 'CLIENT') return 'Client'
  if (workspaceType === 'PROPERTY') return 'Property'
  if (bt === 'personal') return 'Project'
  return 'Overhead'
}

export function getVendorLabel(workspaceType: string): string {
  if (workspaceType === 'CLIENT') return 'Subcontractor'
  return 'Vendor'
}
