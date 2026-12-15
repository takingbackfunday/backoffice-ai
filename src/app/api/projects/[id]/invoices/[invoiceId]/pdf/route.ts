import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { unauthorized, notFound, serverError } from '@/lib/api-response'
import { generateInvoicePdf } from '@/lib/pdf/invoice-pdf'
import { fetchImageAsDataUri } from '@/lib/pdf/fetch-image'
import { parsePreferences } from '@/types/preferences'
import { DEFAULT_INVOICE_TEMPLATE, isInvoiceTemplateId } from '@/lib/pdf/invoice-templates'
import { computeInvoiceTotals, toDisplay } from '@/lib/money'
import { logger } from '@/lib/log'

interface RouteParams { params: Promise<{ id: string; invoiceId: string }> }

export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()
    const { id, invoiceId } = await params

    const invoice = await prisma.invoice.findFirst({
      where: {
        id: invoiceId,
        OR: [
          { clientProfile: { workspace: { id, userId } } },
          { lease: { unit: { propertyProfile: { workspace: { id, userId } } } } },
          { tenant: { userId, leases: { some: { unit: { propertyProfile: { workspace: { id, userId } } } } } } },
        ],
      },
      include: {
        clientProfile: { include: { workspace: { select: { name: true } } } },
        tenant: { select: { name: true, email: true, phone: true } },
        lease: { include: { tenant: { select: { name: true, email: true, phone: true } } } },
        lineItems: true,
        payments: { where: { voidedAt: null }, orderBy: { paidDate: 'asc' } },
      },
    })
    if (!invoice) return notFound('Invoice not found')

    const prefs = await prisma.userPreference.findUnique({ where: { userId } })
    const prefsData = parsePreferences(prefs?.data)
    const paymentMethods = prefsData.paymentMethods ?? {}
    const invoicePaymentNote = prefsData.invoicePaymentNote
    const logoDataUri = prefsData.logoUrl ? await fetchImageAsDataUri(prefsData.logoUrl) : null
    const template = isInvoiceTemplateId(prefsData.invoiceTemplate) ? prefsData.invoiceTemplate : DEFAULT_INVOICE_TEMPLATE
    const showBusinessName = prefsData.invoiceShowBusinessName !== false
    const cp = invoice.clientProfile
    const leaseTenant = invoice.lease?.tenant
    const directTenant = invoice.tenant
    const fromName = prefsData.businessName || prefsData.yourName || cp?.workspace.name || 'Invoice'
    const clientName = cp?.contactName ?? cp?.workspace.name ?? leaseTenant?.name ?? directTenant?.name ?? invoice.invoiceNumber
    const clientEmail = cp?.email ?? leaseTenant?.email ?? directTenant?.email
    const clientPhone = cp?.phone ?? leaseTenant?.phone ?? directTenant?.phone
    const clientAddress = cp?.address ?? null

    const { paid: totalPaid } = computeInvoiceTotals(invoice)

    const pdfBuffer = await generateInvoicePdf({
      invoiceNumber: invoice.invoiceNumber,
      status: invoice.status,
      issueDate: invoice.issueDate.toISOString(),
      dueDate: invoice.dueDate.toISOString(),
      currency: invoice.currency,
      notes: invoice.notes,
      clientName,
      clientCompany: cp?.company ?? undefined,
      clientEmail: clientEmail ?? undefined,
      clientPhone: clientPhone ?? undefined,
      clientAddress: clientAddress ?? undefined,
      fromName,
      fromEmail: prefsData.fromEmail,
      fromPhone: prefsData.fromPhone,
      fromAddress: prefsData.fromAddress,
      fromVatNumber: prefsData.fromVatNumber,
      fromWebsite: prefsData.fromWebsite,
      logoUrl: logoDataUri,
      template,
      showBusinessName,
      lineItems: invoice.lineItems.map(i => ({
        description: i.description,
        quantity: toDisplay(i.quantity),
        qtyUnit: i.qtyUnit ?? undefined,
        unitPrice: toDisplay(i.unitPrice),
        isTaxLine: i.isTaxLine,
      })),
      totalPaid: toDisplay(totalPaid),
      payments: invoice.payments.map(p => ({
        amount: toDisplay(p.amount),
        paidDate: p.paidDate.toISOString(),
        paymentMethod: p.paymentMethod,
      })),
    }, paymentMethods, invoicePaymentNote)

    const filename = `${invoice.invoiceNumber}.pdf`

    const uint8 = new Uint8Array(pdfBuffer)

    return new Response(uint8, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': String(uint8.byteLength),
      },
    })
  } catch (err) {
    logger.error('invoice-pdf', 'GET error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to generate PDF')
  }
}
