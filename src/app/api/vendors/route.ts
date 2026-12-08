import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ok, created } from '@/lib/api-response'
import { authedRoute } from '@/lib/api-handler'
import { seal } from '@/lib/bank-import/secret-box'
import { VENDOR_TIN_PURPOSE } from '@/lib/tax-1099/config'
import { serializeVendorForApp } from '@/lib/tax-1099/service'

import { TAX_CLASSIFICATION_VALUES } from '@/lib/tax-1099/compute'

const CreateVendorSchema = z.object({
  name: z.string().min(1, 'Name is required'),
  email: z.string().email().optional().or(z.literal('')),
  phone: z.string().optional(),
  // Legacy field name; a supplied value is sealed as the vendor TIN.
  taxId: z.string().optional(),
  tin: z.string().nullable().optional(),
  taxClassification: z.enum(TAX_CLASSIFICATION_VALUES).optional(),
  isAttorney: z.boolean().optional(),
  is1099Trackable: z.boolean().optional(),
  mailingAddress: z.string().nullable().optional(),
  specialty: z.string().optional(),
  notes: z.string().optional(),
})

export const GET = authedRoute({
  handler: async ({ userId }) => {
    const vendors = await prisma.vendor.findMany({
      where: { userId },
      include: {
        documents: { orderBy: { createdAt: 'desc' } },
        _count: { select: { workOrders: true, bills: true } },
      },
      orderBy: { name: 'asc' },
    })
    return ok(vendors.map(serializeVendorForApp), { count: vendors.length })
  },
})

export const POST = authedRoute<void, z.infer<typeof CreateVendorSchema>>({
  bodySchema: CreateVendorSchema,
  handler: async ({ userId, body }) => {
    const tin = body.tin?.trim() ? body.tin.trim() : body.taxId?.trim() ? body.taxId.trim() : null
    const vendor = await prisma.vendor.create({
      data: {
        userId,
        name: body.name,
        email: body.email || null,
        phone: body.phone || null,
        taxId: null,
        taxIdCipher: tin ? seal(tin, VENDOR_TIN_PURPOSE) : null,
        taxClassification: body.taxClassification ?? 'UNKNOWN',
        isAttorney: body.isAttorney ?? false,
        is1099Trackable: body.is1099Trackable ?? true,
        mailingAddress: body.mailingAddress?.trim() ? body.mailingAddress.trim() : null,
        specialty: body.specialty || null,
        notes: body.notes || null,
      },
    })
    return created(serializeVendorForApp(vendor))
  },
})
