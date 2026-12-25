/**
 * Property-accounting feature flag (`PROPERTY_ACCOUNTING_ENABLED=1`).
 *
 * Intentionally import-free: server components (e.g. the sidebar) can read
 * the flag without pulling in the Prisma-wired proration service graph.
 * `proration-service.ts` re-exports this for existing callers.
 */
export function propertyAccountingEnabled(): boolean {
  return process.env.PROPERTY_ACCOUNTING_ENABLED === '1'
}
