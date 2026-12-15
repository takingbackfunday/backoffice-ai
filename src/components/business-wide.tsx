import Link from 'next/link'
import { assignmentName, isBusiness } from '@/lib/assignments'
import type { AssignmentContext } from './assignment-upgrade'

export function BusinessWide({ businessType, projects }: AssignmentContext) {
  if (!isBusiness(businessType)) return null
  const overhead = projects.filter(p => p.isActive && p.accountingRole === 'SHARED_OVERHEAD')
  return <section className="mt-8 space-y-2 border-t pt-5 text-sm" aria-label="Business-wide">
    <h2 className="text-base font-semibold">Business-wide</h2>
    <p>Shared costs stay separate from individual {businessType === 'property' ? 'properties' : 'clients'}.</p>
    <div className="flex flex-wrap gap-3">
      {overhead.map(p => <Link className="inline-flex min-h-11 items-center underline" key={p.id}
        href={`/transactions?projectId=${encodeURIComponent(p.id)}`}>{assignmentName(p)} · View entries</Link>)}
      <Link className="inline-flex min-h-11 items-center underline" href="/transactions?projectId=unassigned">Unassigned · Review entries</Link>
      <Link className="inline-flex min-h-11 items-center underline" href="/settings#business-setup">Business setup</Link>
    </div>
  </section>
}
