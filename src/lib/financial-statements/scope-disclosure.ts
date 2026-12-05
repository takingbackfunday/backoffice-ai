/** Shared by live review and new snapshots. Exports render the stored wording, not this constant. */
export const STATEMENT_SCOPE_DISCLOSURE = {
  accounts: 'Selected accounts limit ledger activity, coverage, and bank and card balances. The same ledger filter applies to all P&L periods.',
  deposits: 'Deposit income and liabilities follow a separate project scope: owned leases in the statement currency, excluding projects marked personal / owner. Deposits can be included even if their cash moved through an unselected account.',
  otherItems: 'Recorded debts and balance items (including fixed assets and depreciation) are not limited by the account selection.',
} as const
