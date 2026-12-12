import { NextResponse } from 'next/server'
import { unauthorized } from '@/lib/api-response'

export function isBrowserSessionRequest(request: Request) {
  return !request.headers.has('authorization') && request.headers.has('cookie')
}

/** Call after verifying the user's Clerk session cookie. */
export function checkAttendedRequest(request: Request, sessionId: string | null | undefined) {
  if (!sessionId || !isBrowserSessionRequest(request)) return unauthorized()
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? (process.env.NODE_ENV === 'development' ? request.url : 'https://backoffice.cv')
  if (request.headers.get('origin') !== new URL(appUrl).origin) {
    return NextResponse.json({ data: null, error: 'Forbidden.' }, { status: 403 })
  }
  return null
}
