import { NextResponse } from 'next/server'
import { DebtSplitError } from './policy'
import { DebtPaymentSplitError } from './payment-splits'
import { SplitServiceError } from '@/lib/ledger/splits-service'

/** Map debt-split domain errors to HTTP responses; null = let authedRoute 500. */
export function debtSplitErrorResponse(error: unknown): NextResponse | null {
  if (error instanceof DebtSplitError) {
    return NextResponse.json({ data: null, error: error.message }, { status: error.status })
  }
  if (error instanceof DebtPaymentSplitError) {
    return NextResponse.json({ data: null, error: error.message }, { status: 409 })
  }
  if (error instanceof SplitServiceError) {
    return NextResponse.json({ data: null, error: error.message }, { status: error.status })
  }
  return null
}
