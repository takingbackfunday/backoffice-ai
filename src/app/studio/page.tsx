import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { assignmentContext } from '@/lib/business-type'
import { liveSuggestions } from '@/lib/invoice-matching'
import { AssignmentUpgrade } from '@/components/assignment-upgrade'
import { BusinessWide } from '@/components/business-wide'
import { Sidebar } from '@/components/layout/sidebar'
import { Header } from '@/components/layout/header'
import { StudioClient } from '@/components/studio/studio-client'
import { fetchStudioKpis, fetchClientCardSummaries, fetchLightweightInvoices, fetchLightweightQuotes, fetchInvoicePickerClients } from '@/lib/studio-kpis'

interface PageProps {
  searchParams: Promise<{ onboarding?: string }>
}

export default async function StudioPage({ searchParams }: PageProps) {
  const params = await searchParams
  const isOnboarding = params.onboarding === '1'
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const now = new Date()
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)

  // Parallel fetch: KPIs, card summaries, lightweight invoices, and quotes via SQL
  // Plus auxiliary data (preferences, suggestions, etc.)
  const [kpis, cardSummaries, pickerClients, flatInvoices, flatQuotes, assignments, pendingSuggestions, recentPaymentsCount] = await Promise.all([
    fetchStudioKpis(userId),
    fetchClientCardSummaries(userId),
    fetchInvoicePickerClients(userId),
    fetchLightweightInvoices(userId),
    fetchLightweightQuotes(userId),
    assignmentContext(userId),
    liveSuggestions(prisma, userId, { clientsOnly: true }).then(list => list.length),
    prisma.invoicePayment.count({
      where: {
        paidDate: { gte: sevenDaysAgo }, voidedAt: null,
        invoice: { clientProfile: { workspace: { userId, type: 'CLIENT', accountingRole: 'STANDARD', isActive: true } } },
      },
    }),
  ])

  // Group flatQuotes by clientProfileId to populate accepted/sent arrays
  const flatQuotesByClient = new Map<string, typeof flatQuotes>()
  for (const q of flatQuotes) {
    if (!flatQuotesByClient.has(q.clientProfileId)) {
      flatQuotesByClient.set(q.clientProfileId, [])
    }
    flatQuotesByClient.get(q.clientProfileId)!.push(q)
  }

  // Build client cards from SQL summaries
  const clients = cardSummaries.map(cs => {
    const clientQuotes = flatQuotesByClient.get(cs.clientProfileId) ?? []
    return {
      id: cs.workspaceId,
      name: cs.workspaceName,
      slug: cs.workspaceSlug,
      company: cs.company,
      outstanding: cs.outstanding,
      currency: cs.currency,
      clientProfileId: cs.clientProfileId,
      contactName: cs.contactName,
      email: cs.email,
      paymentTermDays: cs.paymentTermDays,
      billingType: cs.billingType,
      jobs: [] as { id: string; name: string }[],
      acceptedQuotes: clientQuotes.filter(q => q.status === 'ACCEPTED').map(q => ({
        id: q.id,
        quoteNumber: q.quoteNumber,
        title: q.title,
        totalQuoted: q.totalQuoted,
        currency: q.currency,
        hasInvoice: q.hasInvoice,
        jobName: q.jobName,
      })),
      sentQuotes: clientQuotes.filter(q => q.status === 'SENT').map(q => ({
        id: q.id,
        quoteNumber: q.quoteNumber,
        title: q.title,
        totalQuoted: q.totalQuoted,
        currency: q.currency,
        sentAt: q.sentAt,
        jobName: q.jobName,
      })),
      invoices: [] as { id: string; invoiceNumber: string; status: string; issueDate: string; dueDate: string; currency: string; total: number; paid: number; jobName: string | null }[],
      receiptCount: 0,
    }
  })

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col">
        <Header title="Client Hub" />
        <main className="flex-1 p-6" role="main">
          <AssignmentUpgrade {...assignments} />
          <div className="mb-6">
            <h1 className="text-xl font-bold">Client Hub</h1>
            <p className="text-sm text-muted-foreground">Overview of your client projects and invoices</p>
          </div>
          <StudioClient
            clients={clients}
            pickerClients={pickerClients}
            flatInvoices={flatInvoices}
            flatQuotes={flatQuotes}
            kpis={kpis}
            pendingSuggestions={pendingSuggestions}
            recentPaymentsCount={recentPaymentsCount}
            isOnboarding={isOnboarding}
          />
          <BusinessWide {...assignments} />
        </main>
      </div>
    </div>
  )
}
