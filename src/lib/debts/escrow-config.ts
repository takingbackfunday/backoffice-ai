/**
 * PITI escrow feature flag (R3): `DEBT_ESCROW_ENABLED=1` gates the escrow
 * carve-out in debt-payment previews, the escrow API routes and the
 * `get_escrow_rollforward` MCP tool. Debt-split previews/proposals ride
 * `LEDGER_SPLITS_ENABLED` as before; with this flag off a rule's escrow
 * config is stored but inert (previews stay 2-way P/I).
 */
export const debtEscrowEnabled = (): boolean => process.env.DEBT_ESCROW_ENABLED === '1'
