import {
  BriefcaseBusiness, Building2, Car, ChartNoAxesCombined, ClipboardCheck, Folder,
  History, Landmark, LayoutDashboard, ListFilter, ListOrdered, ReceiptText,
  Settings, Shapes, Table2, Tags, Upload, Users, Wrench, type LucideIcon,
} from 'lucide-react'
import { getTerminology, type BusinessType } from '@/lib/terminology'

export interface SidebarOptions {
  businessType: BusinessType | null
  reviewEnabled: boolean
  globalIaV2: boolean
  propertyAccountingEnabled?: boolean
  projectHubHref?: string
}

export interface Destination {
  href: string
  label: string
  icon: LucideIcon
}

const dashboard = { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard }
const projects = { href: '/projects', label: 'Projects', icon: Folder }
const vendors = { href: '/vendors', label: 'Vendors', icon: Wrench }
const banking = [
  { href: '/transactions', label: 'Transactions', icon: ListOrdered },
  { href: '/bank-accounts', label: 'Bank Accounts', icon: Landmark },
  { href: '/upload', label: 'Import transactions', icon: Upload },
  { href: '/receipts', label: 'Receipts', icon: ReceiptText },
]

export function sidebarNavigation(options: SidebarOptions, pathname: string) {
  const { businessType, reviewEnabled, globalIaV2, projectHubHref } = options
  const terms = getTerminology(businessType)
  const business = terms !== null && (businessType === 'freelance' || businessType === 'property')
  const propertyTools = businessType === 'property' && options.propertyAccountingEnabled
  const primary: Destination[] = []
  if (business) {
    primary.push({
      href: terms.hubHref,
      label: terms.hubLabel,
      icon: businessType === 'property' ? Building2 : BriefcaseBusiness,
    })
    if (businessType === 'property') primary.push(vendors)
  } else {
    primary.push(dashboard)
    // Unresolved owners may have historical projects of either type.
    if (!businessType) primary.push(projects)
  }
  if (reviewEnabled) primary.push({ href: '/review', label: 'Review', icon: ClipboardCheck })

  const organize: Destination[] = [
    { href: '/categories', label: 'Categories', icon: Tags },
    { href: '/payees', label: 'Payees', icon: Users },
    { href: '/rules', label: 'Rules', icon: ListFilter },
  ]
  if (businessType === 'freelance') organize.push(vendors)
  if (businessType) organize.push(projects)

  const reports: Destination[] = [
    { href: '/pivot', label: 'Pivot Table', icon: Table2 },
    { href: '/tax', label: 'Tax Hub', icon: ChartNoAxesCombined },
  ]
  if (propertyTools) {
    reports.push(
      { href: '/fixed-assets', label: 'Fixed Assets', icon: Shapes },
      { href: '/mileage', label: 'Mileage', icon: Car },
    )
  }

  const footer: Destination[] = []
  if (globalIaV2) footer.push({ href: '/activity', label: 'Activity', icon: History })
  footer.push({ href: '/settings', label: 'Settings', icon: Settings })

  // Resolve a single destination for both the active row and its disclosure.
  const root = `/${pathname.split('/')[1]}`
  let activeHref = root
  if (root === '/accounts') activeHref = '/bank-accounts'
  if (['/tax-close', '/tax-1099', '/financial-statements'].includes(root)
    || (!propertyTools && ['/fixed-assets', '/mileage'].includes(root))) activeHref = '/tax'
  if (root === '/projects' && business && (pathname === '/projects/new' || projectHubHref === terms.hubHref)) {
    activeHref = terms.hubHref
  }

  return {
    primary,
    finances: business ? [dashboard, ...banking] : banking,
    organize, reports, footer, activeHref,
  }
}
