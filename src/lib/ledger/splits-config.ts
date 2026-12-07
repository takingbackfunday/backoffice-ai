/**
 * `LEDGER_SPLITS_ENABLED` (SDD §3.9) gates the split editor and the split
 * write APIs only — never reads: the "LedgerLine" view and the pure expansion
 * always expand existing splits, so totals are identical with the flag off.
 * Default off; enabled by the owner per track (Checkpoint F).
 */
export const ledgerSplitsEnabled = () => process.env.LEDGER_SPLITS_ENABLED === '1'
