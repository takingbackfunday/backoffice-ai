import { prisma } from '@/lib/prisma'
import { NotFoundError } from '@/lib/not-found-error'
import type { Prisma } from '@/generated/prisma/client'

/**
 * Canonical ownership lookups. Every function scopes by `userId` —
 * impossible to forget. Throws NotFoundError if the entity doesn't exist
 * or the user doesn't own it.
 */

export async function requireProject(
  userId: string,
  projectId: string,
  include?: Prisma.ProjectInclude,
) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId },
    ...(include ? { include } : {}),
  })
  if (!project) throw new NotFoundError('Project not found')
  return project
}

export async function requireInvoice(userId: string, invoiceId: string, projectId: string) {
  const invoice = await prisma.invoice.findFirst({
    where: {
      id: invoiceId,
      OR: [
        { clientProfile: { project: { id: projectId, userId } } },
        { lease: { unit: { propertyProfile: { project: { id: projectId, userId } } } } },
        { tenant: { userId, leases: { some: { unit: { propertyProfile: { project: { id: projectId, userId } } } } } } },
        { applicant: { propertyProfile: { project: { id: projectId, userId } } } },
      ],
    },
  })
  if (!invoice) throw new NotFoundError('Invoice not found')
  return invoice
}

export async function requireQuote(userId: string, quoteId: string, projectId: string) {
  const quote = await prisma.quote.findFirst({
    where: {
      id: quoteId,
      clientProfile: { project: { id: projectId, userId } },
    },
  })
  if (!quote) throw new NotFoundError('Quote not found')
  return quote
}

export async function requireVendor(userId: string, vendorId: string) {
  const vendor = await prisma.vendor.findFirst({
    where: { id: vendorId, userId },
  })
  if (!vendor) throw new NotFoundError('Vendor not found')
  return vendor
}

export async function requireTenant(userId: string, tenantId: string) {
  const tenant = await prisma.tenant.findFirst({
    where: { id: tenantId, userId },
  })
  if (!tenant) throw new NotFoundError('Tenant not found')
  return tenant
}
