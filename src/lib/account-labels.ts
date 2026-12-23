type LabelledAccount = { id: string; name: string; archivedAt?: Date | string | null; type?: string | null }

export const isAccountActive = (account: Pick<LabelledAccount, 'archivedAt'>) => account.archivedAt == null

/** Presentation only. Never pass these labels to rules, reports or snapshots. */
export function accountLabels<T extends LabelledAccount>(accounts: readonly T[], base: (a: T) => string = a => a.name) {
  const labels = new Map(accounts.map(a => [a.id, base(a)]))
  for (const full of [false, true]) {
    const counts = new Map<string, number>()
    for (const label of labels.values()) counts.set(label, (counts.get(label) ?? 0) + 1)
    for (const a of accounts) {
      const label = labels.get(a.id)!
      if (counts.get(label) === 1) continue
      const type = a.type ? ` · ${a.type[0]}${a.type.slice(1).toLowerCase().replaceAll('_', ' ')}` : ''
      labels.set(a.id, full ? `${label} (${a.id})` : `${label}${type} · ref ${a.id.slice(-6)}`)
    }
  }
  return labels
}

export function scopeOptions<T extends LabelledAccount>(accounts: T[]): Omit<T, 'archivedAt'>[] {
  const labels = accountLabels(accounts, a => isAccountActive(a) ? a.name : `${a.name} · Archived`)
  return accounts.map(a => {
    const option = { ...a, name: labels.get(a.id)! }
    delete option.archivedAt
    return option
  })
}
