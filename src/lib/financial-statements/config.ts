/**
 * Interim financial statements — feature flag.
 *
 * Defaults off. `FINANCIAL_STATEMENTS_ENABLED=1` turns the feature on;
 * `FINANCIAL_STATEMENTS_ENABLED_USER_IDS` is an optional comma-separated owner
 * allow-list for enabling one user first (Checkpoint E). When off, routes and
 * the MCP catalog behave as if the feature does not exist.
 */

export function financialStatementsEnabled(userId?: string | null): boolean {
  if (process.env.FINANCIAL_STATEMENTS_ENABLED !== '1') return false
  const allowList = (process.env.FINANCIAL_STATEMENTS_ENABLED_USER_IDS ?? '')
    .split(',').map(value => value.trim()).filter(Boolean)
  if (allowList.length === 0) return true
  return Boolean(userId && allowList.includes(userId))
}
