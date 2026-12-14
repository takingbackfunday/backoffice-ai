import { NextResponse } from 'next/server'
import { lockedDateFromError, LockedClassificationImpact, PeriodLockError, periodLockedMessage } from '@/lib/period-locks/guard'
import { CashRowConflictError } from '@/lib/cash-row-exclusivity'
import { BusinessTypeError } from '@/lib/business-type'

export interface ApiResponse<T = unknown> {
  data: T | null
  error: string | null
  meta?: Record<string, unknown>
}

export function ok<T>(data: T, meta?: Record<string, unknown>): NextResponse<ApiResponse<T>> {
  return NextResponse.json({ data, error: null, ...(meta ? { meta } : {}) }, { status: 200 })
}

export function created<T>(data: T): NextResponse<ApiResponse<T>> {
  return NextResponse.json({ data, error: null }, { status: 201 })
}

export function badRequest(message: string): NextResponse<ApiResponse<null>> {
  return NextResponse.json({ data: null, error: message }, { status: 400 })
}

export function unauthorized(message = 'Unauthorized'): NextResponse<ApiResponse<null>> {
  return NextResponse.json({ data: null, error: message }, { status: 401 })
}

export function forbidden(message = 'Forbidden'): NextResponse<ApiResponse<null>> {
  return NextResponse.json({ data: null, error: message }, { status: 403 })
}

export function notFound(message = 'Resource not found'): NextResponse<ApiResponse<null>> {
  return NextResponse.json({ data: null, error: message }, { status: 404 })
}

export function conflict<T = null>(message: string, opts?: { meta?: Record<string, unknown>; data?: T }): NextResponse<ApiResponse<T | null>> {
  return NextResponse.json(
    { data: opts?.data ?? null, error: message, ...(opts?.meta ? { meta: opts.meta } : {}) },
    { status: 409 },
  )
}

export function serverError(message = 'An unexpected error occurred. Please try again.'): NextResponse<ApiResponse<null>> {
  return NextResponse.json({ data: null, error: message }, { status: 500 })
}

export function periodLockResponse(error: unknown) {
  if (error instanceof LockedClassificationImpact) return conflict(error.message,
    { meta: { code: error.code, lockedRowCount: error.count, lockedThroughDate: error.through } })
  const date = lockedDateFromError(error)
  if (date) return conflict(periodLockedMessage(date), { meta: { code: 'PERIOD_LOCKED', date } })
  if (error instanceof PeriodLockError) return NextResponse.json({ data: null, error: error.message, meta: { code: error.code } }, { status: error.status })
  return null
}

export function cashRowConflictResponse(error: unknown) {
  if (error instanceof CashRowConflictError) {
    return conflict(error.message, { meta: { code: error.code } })
  }
  return null
}

export function businessTypeErrorResponse(error: unknown) {
  if (error instanceof BusinessTypeError) {
    return conflict(error.message, { meta: { code: error.code } })
  }
  return null
}

export function depositEvidenceResponse(error: unknown) {
  if (!(error instanceof Error) || !('code' in error) || error.code !== 'P2003') return null
  const meta = (error as Error & { meta?: unknown }).meta
  if (!/SecurityDepositEvent_(?:leaseId|transactionId)_fkey/.test(`${error.message} ${JSON.stringify(meta)}`)) return null
  return conflict('This record substantiates a security deposit. Review the linked event in the lease’s deposit roll-forward before deleting it.',
    { meta: { code: 'DEPOSIT_EVIDENCE_LINK' } })
}
