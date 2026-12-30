import type { Account, Project, ProjectType, Transaction, TransactionSplit, ImportBatch, InstitutionSchema, Category, CategoryGroup, Payee, ImportProfile } from '@/generated/prisma/client'
import type { StatementHeaderDraft } from '@/lib/csv-processor'

// Re-export Prisma types for convenience
export type { Account, Project, ProjectType, Transaction, TransactionSplit, ImportBatch, InstitutionSchema, Category, CategoryGroup, Payee, ImportProfile }

export type AccountType = 'CREDIT_CARD' | 'DEBIT_CARD' | 'CHECKING' | 'SAVINGS' | 'BUSINESS_CHECKING' | 'TRUST_ACCOUNT'

// CSV column mapping stored in InstitutionSchema.csvMapping
export type AmountMode = 'single' | 'split'

export interface CsvMapping {
  dateCol: string
  descCol: string
  /** Absent = 'single' for compatibility with existing profiles. */
  amountMode?: AmountMode
  /** Required in single mode. */
  amountCol?: string
  /** Required in split mode: money out. */
  debitCol?: string
  /** Required in split mode: money in. */
  creditCol?: string
  dateFormat?: string  // optional — auto-detected from column values when absent
  amountSign: 'normal' | 'inverted'
  notesCol?: string
}

// Preview row shown before committing an import
export interface PreviewRow {
  date: string
  amount: number
  description: string
  notes?: string | null
  duplicateHash: string
  occurrence?: number
  isDuplicate: boolean
  baseHash?: string
  storedCount?: number
  existingCount?: number
  locked?: boolean
  fileIndex?: number
  overlapWarning?: boolean
  includeOverlap?: boolean
  suggestedProjectId?: string | null
  projectId?: string | null
  rawData: Record<string, string>
  filename?: string
  // Populated by the rules engine on the server
  suggestedCategory: string | null
  suggestedCategoryId: string | null
  payeeId: string | null
  /** Server's auto-suggested payee at preview time; distinguishes unedited auto-suggestions from explicit payee choices. */
  suggestedPayeeId?: string | null
  suggestedPayeeName?: string | null
  suggestionConfidence: 'high' | 'medium' | null
  matchedRuleId: string | null
}

// A single parsed file ready for mapping/preview/import
export interface UploadFile {
  filename: string
  headers: string[]
  csvText: string
  source: 'csv' | 'pdf' | 'excel'
  original?:
    | { kind: 'local'; file: File; sheetName?: string }
    | { kind: 'bank'; sessionId: string; artifactId: string; filename: string; mimeType: string }
}

export interface SourceScopeMeta {
  basis: 'DECLARED_PERIOD' | 'OBSERVED_SPAN'
  from: string
  to: string
  rowCount: number
  currency: string
}

export interface ReplacementCandidate {
  batchId: string
  createdAt: string
  basis: 'DECLARED_PERIOD' | 'OBSERVED_SPAN'
  from: string
  to: string
  inputCount: number
  insertedCount: number | null
  matchedExistingCount: number | null
  sourceOnlyCount: number | null
  completeness: 'COMPLETE' | 'INCOMPLETE' | 'UNKNOWN'
  currency: string
}

// Per-file preview metadata returned by the preview API
export interface FilePreviewMeta {
  filename: string
  rowCount: number
  unreadable?: number
  statementHeader?: StatementHeaderDraft
  /** Opaque, memory-only token. Echo at its original file index. */
  sourceManifest?: string
  canCheckExisting?: boolean
  /** Replacement scope for the new file; present only with candidates. */
  sourceScope?: SourceScopeMeta
  /** Active earlier uploads this single CSV may replace; absent when none. */
  replacementCandidates?: ReplacementCandidate[]
}

// Upload wizard state shape
export interface UploadState {
  step: 'upload' | 'map-columns' | 'preview' | 'done'
  accountId: string | null
  files: UploadFile[]
  signature: string | null
  profileHit: ImportProfile | null
  lastImport: { imported: number; skipped: number; unreadable: number; jobIds: string[];
    batchIds?: string[]; duplicates?: number; excluded?: number; fileCount?: number
    /** Per-file declared-totals comparison from the preview, carried into the done dialog. */
    reconciliations?: { filename: string; expectedCredits: number | null; expectedDebits: number | null;
      actualCredits: number; actualDebits: number; creditsMatch: boolean | null; debitsMatch: boolean | null;
      matched: boolean }[]
    perFile?: { filename: string; imported: number; duplicates: number; excluded: number; locked: number; unreadable: number; sourceBatchId?: string }[]
    lockedRows?: { count: number; firstDate: string | null; lastDate: string | null } } | null
  profileStatus: 'idle' | 'loading' | 'done'
  previewRows: PreviewRow[]
  totalRows: number
  duplicateCount: number
  perFile: FilePreviewMeta[]
}

// Paginated list meta
export interface PaginationMeta {
  page: number
  pageSize: number
  total: number
  totalPages: number
}

// Transaction with relations for display.
// Canonical `projectId` / `project` (the `Transaction.projectId` scalar comes
// from the Prisma model). REST payloads may still carry legacy
// `workspaceId` / `workspace` mirrors; normalize those at ingest (see
// `normalizeTransactionRow`) instead of widening this DTO.
export type TransactionWithRelations = Transaction & {
  account: Account & { institution: InstitutionSchema }
  project: Project | null
  categoryRef: (Category & { group: CategoryGroup }) | null
  payee: Payee | null
  receipts: { id: string }[]
  /** Ledger split lines when the row is split; expanded reads always include them. */
  splits?: (TransactionSplit & { project: Project | null })[]
  /**
   * Sum (fixed-2 string) of this entry's split lines matching the active
   * line-level filter, when the server computed one (R1a). Display-only:
   * the parent `amount` remains the bank entry amount.
   */
  matchedAmount?: string
}

// === Projects expansion types ===

export type { ClientProfile, Job, PropertyProfile, Unit, Lease, Tenant, TenantFile, Message, MaintenanceRequest, Invoice, InvoiceLineItem, InvoicePayment } from '@/generated/prisma/client'

export type BillingType = 'HOURLY' | 'FIXED' | 'RETAINER' | 'MILESTONE'
export type JobStatus = 'DRAFT' | 'ACTIVE' | 'ON_HOLD' | 'COMPLETED' | 'CANCELLED'
export type PropertyType = 'RESIDENTIAL' | 'MULTI_FAMILY' | 'COMMERCIAL' | 'MIXED_USE' | 'LAND'
export type UnitStatus = 'VACANT' | 'LEASED' | 'NOTICE_GIVEN' | 'PREPARING' | 'MAINTENANCE' | 'LISTED'
export type LeaseStatus = 'DRAFT' | 'ACTIVE' | 'EXPIRING_SOON' | 'MONTH_TO_MONTH' | 'TERMINATED' | 'EXPIRED'
export type TenantFileType = 'LEASE_AGREEMENT' | 'ID_DOCUMENT' | 'PAY_STUB' | 'CREDIT_REPORT' | 'INSPECTION_REPORT' | 'MOVE_IN_PHOTOS' | 'MOVE_OUT_PHOTOS' | 'INSURANCE' | 'OTHER'
export type ChargeType = 'RENT' | 'LATE_FEE' | 'MAINTENANCE' | 'UTILITY' | 'DEPOSIT' | 'OTHER'
export type MaintenancePriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'EMERGENCY'
export type MaintenanceStatus = 'OPEN' | 'SCHEDULED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED'

export const PROJECT_TYPE_LABELS: Record<string, string> = {
  CLIENT: 'Client',
  PROPERTY: 'Property',
  OTHER: 'Other',
}

export const UNIT_STATUS_LABELS: Record<string, string> = {
  VACANT: 'Vacant',
  LEASED: 'Leased',
  NOTICE_GIVEN: 'Notice given',
  PREPARING: 'Preparing',
  MAINTENANCE: 'Maintenance',
  LISTED: 'Listed',
}

export const UNIT_STATUS_COLORS: Record<string, string> = {
  VACANT: 'bg-amber-100 text-amber-800',
  LEASED: 'bg-green-100 text-green-800',
  NOTICE_GIVEN: 'bg-orange-100 text-orange-800',
  PREPARING: 'bg-blue-100 text-blue-800',
  MAINTENANCE: 'bg-red-100 text-red-800',
  LISTED: 'bg-purple-100 text-purple-800',
}

export const LEASE_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Draft',
  ACTIVE: 'Active',
  EXPIRING_SOON: 'Expiring soon',
  MONTH_TO_MONTH: 'Month-to-month',
  TERMINATED: 'Terminated',
  EXPIRED: 'Expired',
}

export const LEASE_STATUS_COLORS: Record<string, string> = {
  DRAFT: 'bg-gray-100 text-gray-800',
  ACTIVE: 'bg-green-100 text-green-800',
  EXPIRING_SOON: 'bg-amber-100 text-amber-800',
  MONTH_TO_MONTH: 'bg-blue-100 text-blue-800',
  TERMINATED: 'bg-red-100 text-red-800',
  EXPIRED: 'bg-gray-100 text-gray-600',
}

export const MAINTENANCE_PRIORITY_LABELS: Record<string, string> = {
  LOW: 'Low',
  MEDIUM: 'Medium',
  HIGH: 'High',
  EMERGENCY: 'Emergency',
}

export const MAINTENANCE_PRIORITY_COLORS: Record<string, string> = {
  LOW: 'bg-gray-100 text-gray-800',
  MEDIUM: 'bg-blue-100 text-blue-800',
  HIGH: 'bg-orange-100 text-orange-800',
  EMERGENCY: 'bg-red-100 text-red-800',
}

export const MAINTENANCE_STATUS_LABELS: Record<string, string> = {
  OPEN: 'Open',
  SCHEDULED: 'Scheduled',
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
}

export const JOB_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Draft',
  ACTIVE: 'Active',
  ON_HOLD: 'On hold',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
}

export const BILLING_TYPE_LABELS: Record<string, string> = {
  HOURLY: 'Hourly',
  FIXED: 'Fixed price',
  RETAINER: 'Retainer',
  MILESTONE: 'Milestone',
}

export const PROPERTY_TYPE_LABELS: Record<string, string> = {
  RESIDENTIAL: 'Residential',
  MULTI_FAMILY: 'Multi-family',
  COMMERCIAL: 'Commercial',
  MIXED_USE: 'Mixed use',
  LAND: 'Land',
}

export const CHARGE_TYPE_LABELS: Record<string, string> = {
  RENT: 'Rent',
  LATE_FEE: 'Late fee',
  MAINTENANCE: 'Maintenance',
  UTILITY: 'Utility',
  DEPOSIT: 'Deposit',
  OTHER: 'Other',
}

export const CHARGE_TYPE_COLORS: Record<string, string> = {
  RENT: 'bg-blue-100 text-blue-800',
  LATE_FEE: 'bg-red-100 text-red-800',
  MAINTENANCE: 'bg-orange-100 text-orange-800',
  UTILITY: 'bg-cyan-100 text-cyan-800',
  DEPOSIT: 'bg-purple-100 text-purple-800',
  OTHER: 'bg-gray-100 text-gray-700',
}

// === Invoice types ===

export type InvoiceStatus = 'DRAFT' | 'SENT' | 'PARTIAL' | 'PAID' | 'OVERDUE' | 'VOID'

export const INVOICE_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Draft',
  SENT: 'Sent',
  PARTIAL: 'Partial',
  PAID: 'Paid',
  OVERDUE: 'Overdue',
  VOID: 'Void',
}

export const INVOICE_STATUS_COLORS: Record<string, string> = {
  DRAFT: 'bg-gray-100 text-gray-700',
  SENT: 'bg-blue-100 text-blue-800',
  PARTIAL: 'bg-amber-100 text-amber-800',
  PAID: 'bg-green-100 text-green-800',
  OVERDUE: 'bg-red-100 text-red-800',
  VOID: 'bg-gray-100 text-gray-400',
}

// === Work Order / Bill types ===

export type WorkOrderStatus = 'OPEN' | 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED' | 'BILLED' | 'PAID' | 'CANCELLED'
export type BillStatus = 'RECEIVED' | 'APPROVED' | 'PAID' | 'VOID'
export type VendorDocumentType = 'W9' | 'INSURANCE_CERT' | 'CONTRACT' | 'OTHER'

export const WORK_ORDER_STATUS_LABELS: Record<string, string> = {
  OPEN: 'Open',
  ASSIGNED: 'Assigned',
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
  BILLED: 'Billed',
  PAID: 'Paid',
  CANCELLED: 'Cancelled',
}

export const WORK_ORDER_STATUS_COLORS: Record<string, string> = {
  OPEN: 'bg-gray-100 text-gray-700',
  ASSIGNED: 'bg-blue-100 text-blue-800',
  IN_PROGRESS: 'bg-amber-100 text-amber-800',
  COMPLETED: 'bg-teal-100 text-teal-800',
  BILLED: 'bg-purple-100 text-purple-800',
  PAID: 'bg-green-100 text-green-800',
  CANCELLED: 'bg-gray-100 text-gray-400',
}

export const BILL_STATUS_LABELS: Record<string, string> = {
  RECEIVED: 'Received',
  APPROVED: 'Approved',
  PAID: 'Paid',
  VOID: 'Void',
}

export const BILL_STATUS_COLORS: Record<string, string> = {
  RECEIVED: 'bg-blue-100 text-blue-800',
  APPROVED: 'bg-amber-100 text-amber-800',
  PAID: 'bg-green-100 text-green-800',
  VOID: 'bg-gray-100 text-gray-400',
}

export const VENDOR_DOCUMENT_TYPE_LABELS: Record<string, string> = {
  W9: 'W-9',
  INSURANCE_CERT: 'Insurance Certificate',
  CONTRACT: 'Contract',
  OTHER: 'Other',
}
