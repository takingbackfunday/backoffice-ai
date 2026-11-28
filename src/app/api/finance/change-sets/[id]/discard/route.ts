import { changeSetAction } from '@/lib/finance/ledger-change-sets/browser-action'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const POST = changeSetAction('discard')
