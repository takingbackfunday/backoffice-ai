'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { accountingRoleLabels, type AccountingRole } from '@/lib/workspaces/accounting-role'

const roles = Object.keys(accountingRoleLabels) as AccountingRole[]

export function AccountingRoleEditor({ projectId, role }: { projectId: string; role: AccountingRole }) {
  const router = useRouter()
  const [saved, setSaved] = useState(role)
  const [selected, setSelected] = useState(role)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)

  async function save() {
    setSaving(true)
    setError(false)
    try {
      const response = await fetch(`/api/projects/${projectId}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountingRole: selected }),
      })
      if (!response.ok) throw new Error('Could not save the accounting role.')
      setSaved(selected)
      router.refresh()
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="mb-6 space-y-2 rounded-lg border p-4">
      <label htmlFor="accounting-role" className="block text-sm font-semibold">Accounting role</label>
      <p id="accounting-role-description" className="text-sm text-muted-foreground">
        Only standard property projects can be listed as Schedule E properties. Shared overhead is shown separately for your preparer.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <select id="accounting-role" aria-describedby="accounting-role-description" value={selected} disabled={saving}
          onChange={event => setSelected(event.target.value as AccountingRole)} className="rounded-md border bg-background px-3 py-2 text-sm">
          {roles.map(value => <option key={value} value={value}>{accountingRoleLabels[value]}</option>)}
        </select>
        <Button type="button" size="sm" disabled={saving || selected === saved} onClick={save}>
          {saving ? 'Saving…' : 'Save accounting role'}
        </Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">Could not save the accounting role. Try again.</p>}
    </section>
  )
}
