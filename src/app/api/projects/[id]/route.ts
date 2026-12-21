import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, unauthorized, notFound, serverError, periodLockResponse, depositEvidenceResponse } from '@/lib/api-response'
import { closeVelocityEnabled } from '@/lib/workspaces/close-velocity-config'

const UpdateProjectSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  isActive: z.boolean().optional(),
  accountingRole: z.enum(['STANDARD', 'SHARED_OVERHEAD', 'PERSONAL', 'UNATTRIBUTED']).optional(),
  client: z.object({
    contactName: z.string().nullish(),
    email: z.union([z.string().email(), z.literal(''), z.null()]).optional(),
    phone: z.string().nullish(),
    company: z.string().nullish(),
    address: z.string().nullish(),
    billingType: z.enum(['HOURLY', 'FIXED', 'RETAINER', 'MILESTONE']).optional(),
    defaultRate: z.number().optional(),
    currency: z.string().optional(),
    paymentTermDays: z.number().int().min(0).optional(),
  }).optional(),
  property: z.object({
    address: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    zipCode: z.string().optional(),
    country: z.string().optional(),
    propertyType: z.enum(['RESIDENTIAL', 'MULTI_FAMILY', 'COMMERCIAL', 'MIXED_USE', 'LAND']).optional(),
    yearBuilt: z.number().int().optional(),
    squareFootage: z.number().int().optional(),
    lotSize: z.string().optional(),
    purchasePrice: z.number().optional(),
    purchaseDate: z.string().optional(),
    currentValue: z.number().optional(),
    mortgageBalance: z.number().optional(),
  }).optional(),
})

interface RouteParams { params: Promise<{ id: string }> }

export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()
    const { id } = await params

    const project = await prisma.project.findFirst({
      where: { id, userId },
      include: {
        clientProfile: { include: { jobs: { orderBy: { createdAt: 'desc' } } } },
        propertyProfile: {
          include: {
            units: {
              include: {
                leases: {
                  where: { status: { in: ['ACTIVE', 'EXPIRING_SOON', 'MONTH_TO_MONTH'] } },
                  include: { tenant: true },
                  orderBy: { startDate: 'desc' },
                  take: 1,
                },
                _count: { select: { maintenanceRequests: true } },
              },
              orderBy: { unitLabel: 'asc' },
            },
          },
        },
        _count: { select: { transactions: true } },
      },
    })

    if (!project) return notFound('Project not found')
    return ok({
      ...project,
      clientProfile: project.clientProfile ? { ...project.clientProfile, workspaceId: project.clientProfile.projectId } : null,
      propertyProfile: project.propertyProfile ? { ...project.propertyProfile, workspaceId: project.propertyProfile.projectId } : null,
    })
  } catch {
    return serverError('Failed to fetch project')
  }
}

export async function PATCH(request: Request, { params }: RouteParams) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()
    const { id } = await params

    const existing = await prisma.project.findFirst({ where: { id, userId } })
    if (!existing) return notFound('Project not found')

    const body = await request.json()
    const parsed = UpdateProjectSchema.safeParse(body)
    if (!parsed.success) {
      return badRequest(parsed.error.errors.map((e) => e.message).join(', '))
    }

    const { name, description, isActive, accountingRole, client, property } = parsed.data
    if (accountingRole !== undefined && !closeVelocityEnabled()) return notFound()

    const project = await prisma.project.update({
      where: { id, userId },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(isActive !== undefined ? { isActive } : {}),
        ...(accountingRole !== undefined ? { accountingRole } : {}),
        ...(client && existing.type === 'CLIENT' ? {
          clientProfile: { update: client },
        } : {}),
        ...(property && existing.type === 'PROPERTY' ? {
          propertyProfile: {
            update: {
              ...property,
              purchaseDate: property.purchaseDate ? new Date(property.purchaseDate) : undefined,
            },
          },
        } : {}),
      },
      include: {
        clientProfile: true,
        propertyProfile: true,
      },
    })

    return ok({
      ...project,
      clientProfile: project.clientProfile ? { ...project.clientProfile, workspaceId: project.clientProfile.projectId } : null,
      propertyProfile: project.propertyProfile ? { ...project.propertyProfile, workspaceId: project.propertyProfile.projectId } : null,
    })
  } catch {
    return serverError('Failed to update project')
  }
}

export async function DELETE(_request: Request, { params }: RouteParams) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()
    const { id } = await params

    const existing = await prisma.project.findFirst({ where: { id, userId } })
    if (!existing) return notFound('Project not found')
    if (existing.isDefault || existing.accountingRole === 'PERSONAL' || existing.accountingRole === 'SHARED_OVERHEAD') {
      return badRequest('Built-in assignment destinations cannot be deleted here.')
    }

    // Split lines reference their project with FK Restrict; refuse with a
    // friendly message instead of surfacing a foreign-key error (SDD §2.2).
    const splitCount = await prisma.transactionSplit.count({ where: { projectId: id, userId } })
    if (splitCount > 0) {
      return badRequest('Cannot delete project: it is used by transaction splits')
    }

    await prisma.project.delete({ where: { id } })
    return ok({ deleted: true })
  } catch (error) {
    return periodLockResponse(error) ?? depositEvidenceResponse(error) ?? serverError('Failed to delete project')
  }
}
