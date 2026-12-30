import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/financial-statements/[setId]',
  title: 'Statement set detail',
  purpose: 'Work one interim statement set: scope and dates, balance anchors and roll-forward ties, classification roles, the debt schedule and fixed assets, then review, freeze and issue the lender package.',
  jobsToBeDone: [
    'Enter dated balance anchors with evidence and clear roll-forward breaks',
    'Classify unclassified activity with statement roles',
    'Enter the debt schedule, fixed assets and other balance items',
    'Set a debt payment rule and propose principal/interest splits (anchored or owner-entered fixed) for browser review',
    'Review the income statement, balance sheet and equity tie',
    'Trace operating expense categories to contributing amounts and evidence in the live preview or a saved revision',
    'Compare prior YTD and full-year profit and loss and record variance notes',
    'Freeze a draft snapshot and issue the package owner-side',
  ],
  deepLinks: {},
  reads: [
    'FinancialStatementSet', 'FinancialStatementSnapshot', 'AccountBalanceAnchor', 'Debt', 'DebtBalance', 'DebtPaymentRule',
    'BalanceItem', 'Transaction', 'Account', 'Category', 'CategoryGroup', 'Lease', 'Project', 'StatementPeriod', 'SecurityDepositEvent', 'PeriodLock', 'Payee',
    'Receipt', 'Bill', 'WorkOrder',
  ],
  writes: [
    'FinancialStatementSet', 'FinancialStatementSnapshot', 'AccountBalanceAnchor', 'Debt', 'DebtBalance', 'DebtPaymentRule', 'DebtSplitBatch',
    'BalanceItem', 'Category', 'PeriodLock',
  ],
  relatedRoutes: ['/transactions', '/upload', '/portfolio', '/tax-close'],
}
