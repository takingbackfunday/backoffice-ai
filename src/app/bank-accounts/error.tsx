'use client'

/**
 * Route boundary for Bank Accounts. If a server render fails (including
 * during a soft refresh), show this instead of stale figures presented as
 * current. `reset` retries the render; reload is the explicit fallback.
 */
export default function BankAccountsError({ reset }: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <div className="flex min-h-screen items-center justify-center p-6" role="main">
      <div className="max-w-md space-y-4 text-center">
        <h1 className="text-xl font-bold">Could not load bank accounts</h1>
        <p className="text-sm text-muted-foreground" role="alert">
          Your saved changes are safe. This page may be out of date.
        </p>
        <div className="flex items-center justify-center gap-3">
          <button
            type="button"
            className="rounded-md bg-[#3C3489] px-4 py-1.5 text-sm font-medium text-[#EEEDFE] hover:bg-[#2d2770]"
            onClick={() => reset()}
          >
            Try again
          </button>
          <button
            type="button"
            className="rounded-md border px-4 py-1.5 text-sm hover:bg-muted"
            onClick={() => window.location.reload()}
          >
            Reload page
          </button>
        </div>
      </div>
    </div>
  )
}
