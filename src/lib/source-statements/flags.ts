/**
 * Increment 2 — automatic bank check feature flag.
 *
 * `SOURCE_STATEMENT_CHECK_ENABLED` defaults OFF: absent (or any value other
 * than exactly '1') means the feature is absent — no source reads or
 * writes, no evaluator, no UI notes. Existing import/coverage behaviour is
 * unchanged. Storage protections (SQL guards) and the restricted operator
 * owner purge remain available while the flag is off: turning capture off
 * never disables erasure.
 */
export function sourceStatementCheckEnabled(): boolean {
  return process.env.SOURCE_STATEMENT_CHECK_ENABLED === '1'
}
