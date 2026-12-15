import type { Prisma } from '@/generated/prisma/client'
import type { BusinessType } from '@/lib/business-type'
import { builtIns, isBusiness, missingBuiltIns } from '@/lib/assignments'

/** Call inside the serializable setup transaction. Return only newly created
 * overhead for the existing onboarding response; never pick among multiple roles. */
export async function provisionDestinations(tx: Prisma.TransactionClient, userId: string, bt: BusinessType) {
  if (!isBusiness(bt)) return null
  const existing = await tx.workspace.findMany({
    where: { userId },
    select: { id: true, name: true, slug: true, type: true, isDefault: true, accountingRole: true, isActive: true },
  })
  let overhead = null
  for (const role of missingBuiltIns(bt, existing)) {
    const { name, slug, detail } = builtIns[role]
    let suffix = ''
    for (let i = 2; existing.some(p => p.slug === slug + suffix || p.name.toLowerCase() === (name + suffix).toLowerCase()); i++) {
      suffix = `-${i}`
    }
    const created = await tx.workspace.create({
      data: {
        userId, type: 'OTHER', accountingRole: role, name: name + suffix, slug: slug + suffix,
        description: detail, isDefault: role === 'SHARED_OVERHEAD' && !existing.some(p => p.isDefault),
      },
      select: { id: true, name: true, slug: true },
    })
    if (role === 'SHARED_OVERHEAD') overhead = created
  }
  return overhead
}
