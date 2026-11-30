import { propertyChangeAction } from '@/lib/finance/property-changes/browser-action'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const POST = propertyChangeAction('discard')
