/**
 * Interim financial statements — service error with an HTTP status mapping.
 * Kept in its own module so `load.ts` can throw it without importing the
 * service (which imports the loader).
 */

export class FinancialStatementsError extends Error {
  constructor(message: string, readonly status = 400, readonly code?: string) {
    super(message)
    this.name = 'FinancialStatementsError'
  }
}
