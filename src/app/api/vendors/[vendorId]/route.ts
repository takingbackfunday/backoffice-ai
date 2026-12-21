import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ok } from '@/lib/api-response'
import { authedRoute } from '@/lib/api-handler'
import { requireVendor } from '@/lib/authz'
import { withWorkspaceId } from '@/lib/project-fields'
import { serializeVendorForApp, updateVendorTin } from '@/lib/tax-1099/service'
import { TAX_CLASSIFICATION_VALUES } from '@/lib/tax-1099/compute'

const ParamsSchema = z.object({ vendorId: z.string() })

const UpdateVendorSchema = z.object({
  name: z.string().min(1).optional(),
  email: z.string().email().optional().or(z.literal('')),
  phone: z.string().optional(),
  // Legacy field name; a non-empty value is sealed as the vendor TIN.
  taxId: z.string().optional(),
  // App-only TIN entry: non-empty seals, null clears, omitted keeps.
  tin: z.string().nullable().optional(),
  taxClassification: z.enum(TAX_CLASSIFICATION_VALUES).optional(),
  isAttorney: z.boolean().optional(),
  is1099Trackable: z.boolean().optional(),
  mailingAddress: z.string().nullable().optional(),
  specialty: z.string().optional(),
  notes: z.string().optional(),
})

export const GET = authedRoute<{ vendorId: string }>({
  paramsSchema: ParamsSchema,
  handler: async ({ userId, params }) => {
    await requireVendor(userId, params.vendorId)
    const vendor = await prisma.vendor.findUnique({
      where: { id: params.vendorId, userId },
      include: {
        documents: { orderBy: { createdAt: 'desc' } },
        workOrders: {
          where: { userId, project: { userId } },
          include: {
            bills: {
              where: { userId, OR: [{ projectId: null }, { project: { userId } }] },
              include: { transaction: { select: { id: true, date: true, amount: true, description: true } } },
            },
            project: { select: { id: true, name: true, slug: true } },
            job: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: 'desc' },
        },
        bills: {
          where: { userId, OR: [{ projectId: null }, { project: { userId } }] },
          include: { workOrder: { select: { id: true, title: true } } },
          orderBy: { issueDate: 'desc' },
        },
      },
    })
    if (!vendor) return ok(vendor)
    const serialized = serializeVendorForApp(vendor)
    return ok({
      ...serialized,
      bills: serialized.bills.map(withWorkspaceId),
      workOrders: serialized.workOrders.map(wo => ({
        ...withWorkspaceId(wo), workspace: wo.project, bills: wo.bills.map(withWorkspaceId),
      })),
    })
  },
})

export const PATCH = authedRoute<{ vendorId: string }, z.infer<typeof UpdateVendorSchema>>({
  paramsSchema: ParamsSchema,
  bodySchema: UpdateVendorSchema,
  handler: async ({ userId, params, body }) => {
    await requireVendor(userId, params.vendorId)
    const updated = await prisma.vendor.update({
      where: { id: params.vendorId },
      data: {
        ...(body.name !== undefined && { name: body.name }),
        ...(body.email !== undefined && { email: body.email || null }),
        ...(body.phone !== undefined && { phone: body.phone || null }),
        ...(body.taxClassification !== undefined && { taxClassification: body.taxClassification }),
        ...(body.isAttorney !== undefined && { isAttorney: body.isAttorney }),
        ...(body.is1099Trackable !== undefined && { is1099Trackable: body.is1099Trackable }),
        ...(body.mailingAddress !== undefined && {
          mailingAddress: body.mailingAddress?.trim() ? body.mailingAddress.trim() : null,
        }),
        ...(body.specialty !== undefined && { specialty: body.specialty || null }),
        ...(body.notes !== undefined && { notes: body.notes || null }),
      },
    })
    // TIN is handled separately (sealed); a legacy non-empty taxId seals too.
    const tinValue = body.tin !== undefined ? body.tin : body.taxId?.trim() ? body.taxId : undefined
    const finalVendor = tinValue !== undefined
      ? await updateVendorTin(userId, params.vendorId, tinValue)
      : serializeVendorForApp(updated)
    return ok(finalVendor)
  },
})

export const DELETE = authedRoute<{ vendorId: string }>({
  paramsSchema: ParamsSchema,
  handler: async ({ userId, params }) => {
    await requireVendor(userId, params.vendorId)
    await prisma.vendor.delete({ where: { id: params.vendorId } })
    return ok({ deleted: true })
  },
})
