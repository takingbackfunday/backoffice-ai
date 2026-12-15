'use client'

import Link from 'next/link'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { builtIns, isBuiltIn, isBusiness, type AssignmentProject } from '@/lib/assignments'
import { AssignmentUpgrade, type AssignmentContext } from '../assignment-upgrade'

function Destination({ project }: { project: AssignmentProject }) {
  const router = useRouter()
  const [name, setName] = useState(project.name)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  if (!isBuiltIn(project.accountingRole)) return null
  const role = builtIns[project.accountingRole]
  async function rename() {
    setSaving(true)
    setError('')
    try {
      const response = await fetch(`/api/projects/${project.id}/display-name`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), previous: project.name }),
      })
      if (!response.ok) throw new Error((await response.json()).error)
      router.refresh()
    } catch (e) { setError(e instanceof Error ? e.message : 'Refresh and retry.') }
    finally { setSaving(false) }
  }
  return <div className="space-y-1">
    <label htmlFor={`rename-${project.id}`} className="font-medium">{role.name}</label>
    <p className="text-muted-foreground">{role.detail}.</p>
    <div className="flex gap-2">
      <input id={`rename-${project.id}`} className="min-h-11 min-w-0 flex-1 rounded border px-3" value={name}
        maxLength={100} onChange={e => setName(e.target.value)} />
      <button type="button" className="min-h-11 rounded border px-3 disabled:opacity-50" onClick={rename}
        disabled={saving || !name.trim() || name.trim() === project.name}>{saving ? 'Saving…' : 'Rename'}</button>
    </div>
    <Link className="underline" href={`/transactions?projectId=${project.id}`}>View entries for {project.name}</Link>
    {error && <p role="alert">{error}</p>}
  </div>
}

export function BusinessSetup(context: AssignmentContext) {
  const { projects, businessType } = context
  return <section id="business-setup" className="space-y-4 text-sm">
    <h3 className="text-base font-semibold">Business setup</h3>
    <p>Type: {businessType === 'property' ? 'Property' : businessType === 'freelance' ? 'Freelance' : businessType === 'personal' ? 'Personal' : 'Not selected'}</p>
    {isBusiness(businessType) && <>
      <AssignmentUpgrade {...context} />
      <p>Renaming changes only the display name. Existing assignments and rules stay in place.</p>
      {projects.filter(p => p.isActive && isBuiltIn(p.accountingRole)).map(p => <Destination key={`${p.id}:${p.name}`} project={p} />)}
      {projects.filter(p => p.accountingRole === 'UNATTRIBUTED').map(p =>
        <Link key={p.id} className="block underline" href={`/transactions?projectId=${p.id}`}>Review legacy assignments · {p.name} (Unassigned)</Link>)}
    </>}
  </section>
}
