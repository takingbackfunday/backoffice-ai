/**
 * `TAX_1099_ENABLED` (SDD §3.13) — bare boolean, default off, owner-accepted
 * at Checkpoint E design time (2026-12-08), mirroring `LEDGER_SPLITS_ENABLED`.
 * When off, the report page/APIs return 404 and the MCP catalog is unchanged;
 * the owner enables it explicitly once the data track (H1a/H1b) is ready.
 */
export const tax1099Enabled = () => process.env.TAX_1099_ENABLED === '1'

/** secret-box purpose for vendor TIN ciphertexts (SDD §2.2/§7). */
export const VENDOR_TIN_PURPOSE = 'vendor-tin'
