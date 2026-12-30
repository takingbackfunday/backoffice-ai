import { auth, clerkClient } from '@clerk/nextjs/server'
import { NextResponse } from 'next/server'
import { canUseFinance, FINANCE_READ } from '@/lib/mcp/finance-access'
import { FinanceExportInputError } from '@/lib/mcp/finance-report'
import { FinanceExportSnapshotError } from '@/lib/finance-export-snapshots/service'

/** Auth failures raised by `requireFinanceUserId`, mapped by `accountantExportErrorResponse`. */
export class AccountantExportAuthError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'AccountantExportAuthError'
  }
}

export function failure(message: string, status: number) {
  return NextResponse.json({ data: null, error: message }, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}

export function dataResponse<T>(data: T, status = 200) {
  return NextResponse.json({ data }, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}

/**
 * Clerk session + finance-read gate, mirroring the existing live export
 * `GET`. `userId` comes from auth only — never body or query.
 */
export async function requireFinanceUserId(): Promise<string> {
  const { userId } = await auth()
  if (!userId) throw new AccountantExportAuthError('Unauthorized', 401)

  const user = await (await clerkClient()).users.getUser(userId)
  if (!canUseFinance([FINANCE_READ], false, user.publicMetadata.role)) {
    throw new AccountantExportAuthError('Forbidden', 403)
  }
  return userId
}

export async function readJsonBody(request: Request): Promise<unknown> {
  return request.json().catch(() => null)
}

/**
 * Map known export errors to their exact status; anything else is a generic
 * 500 with no payload, bytes, or raw database error leaked.
 */
export function accountantExportErrorResponse(error: unknown, fallbackMessage: string) {
  if (error instanceof AccountantExportAuthError ||
      error instanceof FinanceExportInputError ||
      error instanceof FinanceExportSnapshotError) {
    return failure(error.message, error.status)
  }
  // Do not return raw database errors or log financial payloads.
  console.error('[accountant-export] failed')
  return failure(fallbackMessage, 500)
}
