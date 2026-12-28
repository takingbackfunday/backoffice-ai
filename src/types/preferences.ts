import type { PaymentMethods } from '@/lib/pdf/invoice-pdf'
import type { InvoiceTemplateId } from '@/lib/pdf/invoice-templates'
import type { PivotConfig } from '@/lib/pivot/types'
import type { BusinessType } from '@/lib/business-type'
import type { TransactionView } from '@/lib/transactions/saved-views'

export interface AiSettings {
  enabled: boolean
  csvMappingValidation: boolean
}

export interface InvoiceDefaults {
  taxEnabled?: boolean
  taxLabel?: string
  taxMode?: 'percent' | 'flat'
  taxRate?: string
  currency?: string
}

export interface UserPreferenceData {
  // Business identity
  businessName?: string
  yourName?: string
  displayName?: string
  /** Read-only in preferences responses; sourced from UserPreference.businessType. */
  businessType?: BusinessType | null
  logoUrl?: string

  // Invoice sender details
  fromEmail?: string
  fromPhone?: string
  fromAddress?: string
  fromVatNumber?: string
  fromWebsite?: string

  // Invoice settings
  paymentMethods?: PaymentMethods
  invoicePaymentNote?: string
  invoiceNotesDefault?: string
  invoiceDefaults?: InvoiceDefaults
  invoiceTemplate?: InvoiceTemplateId
  invoiceShowBusinessName?: boolean

  // Quote settings
  quoteValidityDays?: number
  quoteTerms?: string

  // Dashboard display currency
  dashboardCurrency?: 'USD' | 'EUR' | 'GBP'

  // AI features (CSV column help requires explicit one-time consent; rule suggestions stay opt-in)
  /**
   * AI master switch + CSV mapping consent. When present, `enabled` gates all
   * AI features and `csvMappingValidation` additionally gates sending CSV
   * sample rows to OpenRouter. Absent = CSV column help OFF until explicit
   * consent is saved (see lib/ai-settings.ts). An explicit `false` is always
   * respected.
   */
  aiSettings?: AiSettings
  aiRuleSuggestions?: boolean
  aiSuggestionsNudgeDismissed?: boolean

  // Work profile
  workDescription?: string

  // Internal / system
  lastRulesAgentRun?: number
  onboardingStep?: string
  /** Stage C C6 goal-led onboarding (HA-C5): starting-point hint only. */
  onboardingGoal?: string

  // Pivot table
  pivotConfig?: Partial<PivotConfig>

  // Transactions saved views (R1b, zero migration; capped at 20, URL-backed filters only)
  transactionViews?: TransactionView[]
}

export const DEFAULT_PAYMENT_NOTE = 'Please include your invoice number and full name in your payment reference.'

export function parsePreferences(raw: unknown): UserPreferenceData {
  return (raw ?? {}) as UserPreferenceData
}
