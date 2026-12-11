export type AccountScopeRow = {
  accountId: string
  name: string
  type: string
  currency: string
  rowCount: number
  totalInflowCents: number
  totalOutflowCents: number
  firstDate: string | null
  lastDate: string | null
  sampleDates: string[]
}

export type WorkspaceScopeRow = {
  workspaceId: string
  name: string
  type: string
  isActive: boolean
  accountingRole: string
  rowCount: number
}

export type ExistingCloseScopeRow = {
  closeId: string
  status: string
  workspaceId: string | null
  filingOwner: string | null
  accountIds: string[]
}

export type TriageAccount = AccountScopeRow & { looksLikeSequentialFixture: boolean }

export type TaxCloseScopeTriage = {
  taxYear: number
  active: TriageAccount[]
  lowActivity: TriageAccount[]
  zeroActivity: TriageAccount[]
  recommendedAccountIds: string[]
  existingCloses: {
    closeId: string
    status: string
    workspaceId: string | null
    filingOwner: string | null
    accountCount: number
    includedLowActivityAccountIds: string[]
    includedZeroActivityAccountIds: string[]
    potentialPrunablePeriods: number
  }[]
  workspaceClues: { workspaceId: string; name: string; code: string; ledgerRows: number }[]
}

function sequentialFixtureAccountIds(accounts: readonly AccountScopeRow[]): Set<string> {
  const singles = accounts
    .filter(account => account.rowCount === 1)
    .map(account => ({ accountId: account.accountId, suffix: /(\d{4})\s*$/.exec(account.name)?.[1] }))
    .filter((entry): entry is { accountId: string; suffix: string } => !!entry.suffix)
  const bySuffix = new Map(singles.map(entry => [Number(entry.suffix), entry.accountId]))
  const flagged = new Set<string>()
  for (const start of [...bySuffix.keys()].sort((a, b) => a - b)) {
    let end = start
    while (bySuffix.has(end + 1)) end += 1
    if (end - start + 1 >= 3) {
      for (let suffix = start; suffix <= end; suffix += 1) flagged.add(bySuffix.get(suffix)!)
    }
  }
  return flagged
}

export function triageCloseScope(
  accounts: readonly AccountScopeRow[],
  workspaces: readonly WorkspaceScopeRow[],
  existingCloses: readonly ExistingCloseScopeRow[],
  taxYear: number,
): TaxCloseScopeTriage {
  const flagged = sequentialFixtureAccountIds(accounts)
  const toTriageAccount = (account: AccountScopeRow): TriageAccount => ({
    ...account,
    sampleDates: account.rowCount >= 1 && account.rowCount <= 4 ? account.sampleDates.slice(0, 4) : [],
    looksLikeSequentialFixture: flagged.has(account.accountId),
  })
  const active = accounts.filter(account => account.rowCount >= 5).map(toTriageAccount)
  const lowActivity = accounts.filter(account => account.rowCount >= 1 && account.rowCount <= 4).map(toTriageAccount)
  const zeroActivity = accounts.filter(account => account.rowCount === 0).map(toTriageAccount)
  const lowIds = new Set(lowActivity.map(account => account.accountId))
  const zeroIds = new Set(zeroActivity.map(account => account.accountId))

  const workspaceClues: TaxCloseScopeTriage['workspaceClues'] = []
  for (const workspace of workspaces) {
    if (workspace.accountingRole === 'UNATTRIBUTED' && workspace.rowCount > 0) {
      workspaceClues.push({ workspaceId: workspace.workspaceId, name: workspace.name,
        code: 'UNATTRIBUTED_WITH_ROWS', ledgerRows: workspace.rowCount })
    }
    if (workspace.isActive && /^test\b|\(to-delete\)/i.test(workspace.name)) {
      workspaceClues.push({ workspaceId: workspace.workspaceId, name: workspace.name,
        code: 'TEST_NAME_CLUE', ledgerRows: workspace.rowCount })
    }
  }

  return {
    taxYear,
    active,
    lowActivity,
    zeroActivity,
    recommendedAccountIds: active.map(account => account.accountId),
    existingCloses: existingCloses.map(close => {
      const includedLowActivityAccountIds = close.accountIds.filter(id => lowIds.has(id))
      const includedZeroActivityAccountIds = close.accountIds.filter(id => zeroIds.has(id))
      return {
        closeId: close.closeId,
        status: close.status,
        workspaceId: close.workspaceId,
        filingOwner: close.filingOwner,
        accountCount: close.accountIds.length,
        includedLowActivityAccountIds,
        includedZeroActivityAccountIds,
        potentialPrunablePeriods: (includedLowActivityAccountIds.length + includedZeroActivityAccountIds.length) * 12,
      }
    }),
    workspaceClues,
  }
}
