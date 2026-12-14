-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "PayeeNetworkDisposition" AS ENUM ('REPORTABLE', 'NETWORK');

-- CreateEnum
CREATE TYPE "ScheduleELine" AS ENUM ('LINE_3_RENTS', 'LINE_4_ROYALTIES', 'LINE_5_ADVERTISING', 'LINE_6_AUTO_TRAVEL', 'LINE_7_CLEANING_MAINTENANCE', 'LINE_8_COMMISSIONS', 'LINE_9_INSURANCE', 'LINE_10_LEGAL_PROFESSIONAL', 'LINE_11_MANAGEMENT_FEES', 'LINE_12_MORTGAGE_INTEREST', 'LINE_13_OTHER_INTEREST', 'LINE_14_REPAIRS', 'LINE_15_SUPPLIES', 'LINE_16_TAXES', 'LINE_17_UTILITIES', 'LINE_18_DEPRECIATION', 'LINE_19_OTHER');

-- CreateEnum
CREATE TYPE "LedgerChangeSetState" AS ENUM ('PENDING', 'APPLIED', 'DISCARDED');

-- CreateEnum
CREATE TYPE "PropertyChangeIntentState" AS ENUM ('PENDING', 'APPLIED', 'DISCARDED');

-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('CREDIT_CARD', 'DEBIT_CARD', 'CHECKING', 'SAVINGS', 'BUSINESS_CHECKING', 'TRUST_ACCOUNT');

-- CreateEnum
CREATE TYPE "RuleSuggestionStatus" AS ENUM ('PENDING', 'ACCEPTED', 'IGNORED');

-- CreateEnum
CREATE TYPE "SyncJobStatus" AS ENUM ('PENDING', 'CONNECTING', 'AWAITING_2FA', 'DOWNLOADING', 'IMPORTING', 'COMPLETE', 'FAILED');

-- CreateEnum
CREATE TYPE "WorkspaceAccountingRole" AS ENUM ('STANDARD', 'SHARED_OVERHEAD', 'PERSONAL', 'UNATTRIBUTED');

-- CreateEnum
CREATE TYPE "ProjectType" AS ENUM ('CLIENT', 'PROPERTY', 'OTHER');

-- CreateEnum
CREATE TYPE "BillingType" AS ENUM ('HOURLY', 'FIXED', 'RETAINER', 'MILESTONE');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'SENT', 'PARTIAL', 'PAID', 'OVERDUE', 'VOID');

-- CreateEnum
CREATE TYPE "InvoicePaymentSuggestionStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "PropertyType" AS ENUM ('RESIDENTIAL', 'MULTI_FAMILY', 'COMMERCIAL', 'MIXED_USE', 'LAND');

-- CreateEnum
CREATE TYPE "UnitStatus" AS ENUM ('VACANT', 'LEASED', 'NOTICE_GIVEN', 'PREPARING', 'MAINTENANCE', 'LISTED');

-- CreateEnum
CREATE TYPE "LeaseContractStatus" AS ENUM ('NONE', 'DRAFTING', 'READY', 'SENT', 'SIGNED', 'COUNTERSIGNED');

-- CreateEnum
CREATE TYPE "SecurityDepositEventKind" AS ENUM ('OPENING_BALANCE', 'HELD', 'RETURNED', 'RETAINED_AS_INCOME', 'APPLIED_TO_RENT', 'TRANSFERRED_OUT', 'TRANSFERRED_IN');

-- CreateEnum
CREATE TYPE "LeaseStatus" AS ENUM ('DRAFT', 'ACTIVE', 'EXPIRING_SOON', 'MONTH_TO_MONTH', 'TERMINATED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "PortalInviteStatus" AS ENUM ('NONE', 'INVITED', 'ACTIVE');

-- CreateEnum
CREATE TYPE "TenantFileType" AS ENUM ('LEASE_AGREEMENT', 'ID_DOCUMENT', 'PAY_STUB', 'CREDIT_REPORT', 'INSPECTION_REPORT', 'MOVE_IN_PHOTOS', 'MOVE_OUT_PHOTOS', 'INSURANCE', 'OTHER');

-- CreateEnum
CREATE TYPE "MaintenancePriority" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'EMERGENCY');

-- CreateEnum
CREATE TYPE "MaintenanceStatus" AS ENUM ('OPEN', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ApplicantStatus" AS ENUM ('INQUIRY', 'APPLICATION_SENT', 'APPLIED', 'SCREENING', 'APPROVED', 'LEASE_OFFERED', 'LEASE_SIGNED', 'REJECTED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "ShowingStatus" AS ENUM ('PROPOSED', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW');

-- CreateEnum
CREATE TYPE "QuoteStatus" AS ENUM ('DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'SUPERSEDED', 'AMENDED', 'INVOICED');

-- CreateEnum
CREATE TYPE "ReceiptStatus" AS ENUM ('PROCESSING', 'NEEDS_REVIEW', 'READY', 'INVOICED', 'FAILED');

-- CreateEnum
CREATE TYPE "ReceiptSource" AS ENUM ('UPLOAD', 'EMAIL', 'CAPTURE');

-- CreateEnum
CREATE TYPE "InboundEmailStatus" AS ENUM ('RECEIVED', 'PROCESSING', 'DONE', 'IGNORED', 'FAILED');

-- CreateEnum
CREATE TYPE "SenderTrust" AS ENUM ('OWNER_VERIFIED', 'UNVERIFIED');

-- CreateEnum
CREATE TYPE "VendorTaxClassification" AS ENUM ('INDIVIDUAL_SOLE_PROP', 'LLC_SINGLE_MEMBER', 'LLC_PARTNERSHIP', 'LLC_S_CORP', 'LLC_C_CORP', 'PARTNERSHIP', 'S_CORP', 'C_CORP', 'TAX_EXEMPT', 'GOVERNMENT', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "VendorDocumentType" AS ENUM ('W9', 'INSURANCE_CERT', 'CONTRACT', 'OTHER');

-- CreateEnum
CREATE TYPE "WorkOrderStatus" AS ENUM ('OPEN', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'BILLED', 'PAID', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BillSource" AS ENUM ('WORK_ORDER', 'MANUAL', 'EMAIL');

-- CreateEnum
CREATE TYPE "BillStatus" AS ENUM ('RECEIVED', 'APPROVED', 'PAID', 'VOID');

-- CreateEnum
CREATE TYPE "BankImportStatus" AS ENUM ('QUEUED', 'STARTING', 'AWAITING_LOGIN', 'NAVIGATING', 'NEEDS_USER', 'CAPTURED', 'COMPLETE', 'FAILED', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "TaxCloseStatus" AS ENUM ('DRAFT', 'RECONCILED', 'NEEDS_REVIEW');

-- CreateEnum
CREATE TYPE "ProrationMethod" AS ENUM ('EQUAL', 'UNIT_COUNT', 'SQUARE_FOOTAGE', 'GROSS_RENT_SHARE', 'CUSTOM_WEIGHTS');

-- CreateEnum
CREATE TYPE "StatementPeriodStatus" AS ENUM ('UNVERIFIED', 'RECONCILED', 'OWNER_ATTESTED', 'NEEDS_REVIEW', 'MISMATCHED');

-- CreateEnum
CREATE TYPE "StatementAttestationKind" AS ENUM ('ZERO_ACTIVITY', 'CLOSED_ACCOUNT', 'BALANCE_DECLARED');

-- CreateEnum
CREATE TYPE "TimingItemState" AS ENUM ('OUTSTANDING', 'CLEARED');

-- CreateEnum
CREATE TYPE "AllocationTreatment" AS ENUM ('RENT_INCOME', 'REFUNDABLE_DEPOSIT', 'EXPENSE', 'EXCLUDED', 'UNRESOLVED');

-- CreateEnum
CREATE TYPE "AllocationBatchState" AS ENUM ('PENDING', 'APPLIED', 'DISCARDED', 'REVERTED');

-- CreateEnum
CREATE TYPE "MovementMatchKind" AS ENUM ('TRANSFER', 'CARD_SETTLEMENT');

-- CreateEnum
CREATE TYPE "StatementRole" AS ENUM ('TRANSFER', 'CARD_PAYMENT', 'OWNER_DRAW', 'OWNER_CONTRIBUTION', 'LOAN_PROCEEDS', 'LOAN_PRINCIPAL', 'DEPOSIT_HELD', 'DEPOSIT_RETURNED', 'CAPITAL_PURCHASE', 'ASSET_SALE_PROCEEDS', 'ESCROW');

-- CreateEnum
CREATE TYPE "BalanceSource" AS ENUM ('STATEMENT', 'ONLINE_BALANCE', 'OWNER_DECLARED');

-- CreateEnum
CREATE TYPE "DebtKind" AS ENUM ('MORTGAGE', 'HELOC', 'TERM_LOAN', 'LINE_OF_CREDIT', 'VEHICLE', 'EQUIPMENT', 'OWNER_LOAN', 'OTHER');

-- CreateEnum
CREATE TYPE "DebtStatus" AS ENUM ('CURRENT', 'PAST_DUE', 'PAID_OFF');

-- CreateEnum
CREATE TYPE "EscrowMode" AS ENUM ('NONE', 'FIXED_MONTHLY', 'PER_PAYMENT_OVERRIDE');

-- CreateEnum
CREATE TYPE "EscrowEntryKind" AS ENUM ('OPENING_BALANCE', 'INITIAL_FUNDING', 'CONTRIBUTION', 'TAX_DISBURSEMENT', 'INSURANCE_DISBURSEMENT', 'PMI_DISBURSEMENT', 'HOA_DISBURSEMENT', 'OTHER_DISBURSEMENT', 'REFUND', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "DebtSplitBatchState" AS ENUM ('PENDING', 'APPLIED', 'DISCARDED');

-- CreateEnum
CREATE TYPE "BalanceItemKind" AS ENUM ('FIXED_ASSET_COST', 'IMPROVEMENTS', 'ACCUMULATED_DEPRECIATION', 'OTHER_ASSET', 'OTHER_LIABILITY');

-- CreateEnum
CREATE TYPE "FixedAssetClass" AS ENUM ('LAND', 'RESIDENTIAL_RENTAL_BUILDING', 'NONRESIDENTIAL_BUILDING', 'QUALIFIED_IMPROVEMENT_PROPERTY', 'LAND_IMPROVEMENT', 'RENTAL_PERSONAL_PROPERTY', 'VEHICLE', 'OFFICE_EQUIPMENT', 'OFFICE_FURNITURE', 'OTHER');

-- CreateEnum
CREATE TYPE "DepreciationMethod" AS ENUM ('SL', 'DB200', 'DB150', 'NONE');

-- CreateEnum
CREATE TYPE "DepreciationConvention" AS ENUM ('MID_MONTH', 'HALF_YEAR', 'MID_QUARTER', 'NONE');

-- CreateEnum
CREATE TYPE "StatementSetStatus" AS ENUM ('DRAFT', 'ISSUED');

-- CreateTable
CREATE TABLE "InstitutionSchema" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "isGlobal" BOOLEAN NOT NULL DEFAULT true,
    "createdByUserId" TEXT,
    "csvMapping" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InstitutionSchema_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "institutionSchemaId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "AccountType" NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "lastImportAt" TIMESTAMP(3),
    "bankAccountHint" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CategoryGroup" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "scheduleRef" TEXT,
    "taxType" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CategoryGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Category" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is1099Trackable" BOOLEAN NOT NULL DEFAULT false,
    "scheduleELineOverride" "ScheduleELine",
    "groupId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "statementRole" "StatementRole",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payee" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "defaultCategoryId" TEXT,
    "vendorId" TEXT,
    "networkDisposition" "PayeeNetworkDisposition",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Payee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Transaction" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "projectId" TEXT,
    "importBatchId" TEXT,
    "categoryId" TEXT,
    "payeeId" TEXT,
    "date" TIMESTAMP(3) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "description" TEXT NOT NULL,
    "category" TEXT,
    "tags" TEXT[],
    "notes" TEXT,
    "rawData" JSONB NOT NULL,
    "duplicateHash" TEXT NOT NULL,
    "splitRevision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Transaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransactionSplit" (
    "id" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "amount" DECIMAL(12,2) NOT NULL,
    "categoryId" TEXT,
    "projectId" TEXT,
    "debtId" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TransactionSplit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportBatch" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerChangeSet" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" TEXT NOT NULL,
    "payloadVersion" INTEGER NOT NULL,
    "reviewVersion" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "selectedCount" INTEGER NOT NULL,
    "changedCount" INTEGER NOT NULL,
    "state" "LedgerChangeSetState" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "purgeAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "resolvedByUserId" TEXT,

    CONSTRAINT "LedgerChangeSet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PropertyChangeIntent" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "payloadVersion" INTEGER NOT NULL,
    "reviewVersion" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "state" "PropertyChangeIntentState" NOT NULL DEFAULT 'PENDING',
    "approvalChannel" TEXT,
    "elicitationClientName" TEXT,
    "elicitationClientVersion" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "purgeAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "resolvedByUserId" TEXT,

    CONSTRAINT "PropertyChangeIntent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetiredLedgerChangeSetRequest" (
    "userId" TEXT NOT NULL,
    "requestId" UUID NOT NULL,

    CONSTRAINT "RetiredLedgerChangeSetRequest_pkey" PRIMARY KEY ("userId","requestId")
);

-- CreateTable
CREATE TABLE "ImportProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "headers" JSONB NOT NULL,
    "mapping" JSONB NOT NULL,
    "accountId" TEXT,
    "source" TEXT NOT NULL DEFAULT 'csv',
    "useCount" INTEGER NOT NULL DEFAULT 1,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImportProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CategorizationRule" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 50,
    "conditions" JSONB NOT NULL,
    "categoryName" TEXT NOT NULL,
    "categoryId" TEXT,
    "payeeId" TEXT,
    "projectId" TEXT,
    "setNotes" TEXT,
    "addTags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CategorizationRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserPreference" (
    "userId" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserPreference_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "RuleSuggestion" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "RuleSuggestionStatus" NOT NULL DEFAULT 'PENDING',
    "conditions" JSONB NOT NULL,
    "categoryName" TEXT NOT NULL,
    "categoryId" TEXT,
    "payeeName" TEXT,
    "payeeId" TEXT,
    "workspaceId" TEXT,
    "workspaceName" TEXT,
    "confidence" TEXT NOT NULL,
    "impact" TEXT NOT NULL,
    "reasoning" TEXT NOT NULL,
    "matchCount" INTEGER NOT NULL DEFAULT 0,
    "totalAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "sourceEdits" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RuleSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankPlaybook" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "loginUrl" TEXT NOT NULL,
    "steps" JSONB NOT NULL,
    "exportPagePath" TEXT,
    "csvDownloadSelector" TEXT,
    "twoFaType" TEXT NOT NULL DEFAULT 'unknown',
    "lastVerifiedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'draft',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BankPlaybook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EncryptedCredential" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "iv" TEXT NOT NULL,
    "authTag" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EncryptedCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyncJob" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "status" "SyncJobStatus" NOT NULL DEFAULT 'PENDING',
    "triggeredBy" TEXT NOT NULL DEFAULT 'manual',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "error" TEXT,
    "imported" INTEGER,
    "skipped" INTEGER,
    "batchId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SyncJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "type" "ProjectType" NOT NULL,
    "accountingRole" "WorkspaceAccountingRole" NOT NULL DEFAULT 'STANDARD',
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TimeEntry" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "jobId" TEXT,
    "date" DATE NOT NULL,
    "minutes" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "billable" BOOLEAN NOT NULL DEFAULT true,
    "rate" DECIMAL(10,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TimeEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientProfile" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "contactName" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "company" TEXT,
    "address" TEXT,
    "billingType" "BillingType" NOT NULL DEFAULT 'HOURLY',
    "defaultRate" DECIMAL(10,2),
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "paymentTermDays" INTEGER NOT NULL DEFAULT 30,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL,
    "clientProfileId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "JobStatus" NOT NULL DEFAULT 'ACTIVE',
    "budgetAmount" DECIMAL(12,2),
    "startDate" TIMESTAMP(3),
    "endDate" TIMESTAMP(3),
    "billingType" "BillingType",
    "defaultRate" DECIMAL(10,2),
    "actualCost" DECIMAL(12,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Invoice" (
    "id" TEXT NOT NULL,
    "clientProfileId" TEXT,
    "jobId" TEXT,
    "leaseId" TEXT,
    "tenantId" TEXT,
    "applicantId" TEXT,
    "invoiceNumber" TEXT NOT NULL,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'DRAFT',
    "issueDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "notes" TEXT,
    "period" TEXT,
    "autoGenerated" BOOLEAN NOT NULL DEFAULT false,
    "sentAt" TIMESTAMP(3),
    "sentTo" TEXT,
    "reminderSentAt" TIMESTAMP(3),
    "replacesInvoiceId" TEXT,
    "quoteId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceLineItem" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(10,3) NOT NULL,
    "qtyUnit" TEXT,
    "unitPrice" DECIMAL(10,2) NOT NULL,
    "isTaxLine" BOOLEAN NOT NULL DEFAULT false,
    "chargeType" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "forgivenAt" TIMESTAMP(3),
    "forgivenBy" TEXT,
    "forgivenReason" TEXT,
    "maintenanceRequestId" TEXT,
    "receiptId" TEXT,

    CONSTRAINT "InvoiceLineItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoicePayment" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "paidDate" TIMESTAMP(3) NOT NULL,
    "paymentMethod" TEXT,
    "notes" TEXT,
    "transactionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMP(3),
    "voidedBy" TEXT,
    "voidReason" TEXT,
    "sourceDeleted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "InvoicePayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoicePaymentSuggestion" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "confidence" TEXT NOT NULL,
    "reasoning" TEXT NOT NULL,
    "status" "InvoicePaymentSuggestionStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InvoicePaymentSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PropertyProfile" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "city" TEXT,
    "state" TEXT,
    "zipCode" TEXT,
    "country" TEXT NOT NULL DEFAULT 'US',
    "propertyType" "PropertyType" NOT NULL DEFAULT 'RESIDENTIAL',
    "yearBuilt" INTEGER,
    "squareFootage" INTEGER,
    "lotSize" TEXT,
    "purchasePrice" DECIMAL(12,2),
    "purchaseDate" TIMESTAMP(3),
    "disposedDate" DATE,
    "currentValue" DECIMAL(12,2),
    "mortgageBalance" DECIMAL(12,2),
    "requireLastMonth" BOOLEAN NOT NULL DEFAULT false,
    "autoGenerateRentInvoice" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PropertyProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Unit" (
    "id" TEXT NOT NULL,
    "propertyProfileId" TEXT NOT NULL,
    "unitLabel" TEXT NOT NULL,
    "status" "UnitStatus" NOT NULL DEFAULT 'VACANT',
    "bedrooms" INTEGER,
    "bathrooms" DECIMAL(3,1),
    "squareFootage" INTEGER,
    "monthlyRent" DECIMAL(10,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Unit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Lease" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "status" "LeaseStatus" NOT NULL DEFAULT 'DRAFT',
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "monthlyRent" DECIMAL(10,2) NOT NULL,
    "securityDeposit" DECIMAL(10,2),
    "paymentDueDay" INTEGER NOT NULL DEFAULT 1,
    "lateFeeAmount" DECIMAL(10,2),
    "lateFeeGraceDays" INTEGER NOT NULL DEFAULT 5,
    "contractStatus" "LeaseContractStatus" NOT NULL DEFAULT 'NONE',
    "contractFileUrl" TEXT,
    "contractFileName" TEXT,
    "contractSentAt" TIMESTAMP(3),
    "contractSignedAt" TIMESTAMP(3),
    "contractNotes" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "applicantId" TEXT,
    "signingToken" TEXT,
    "tenantSignatureName" TEXT,
    "tenantSignatureIp" TEXT,
    "tenantSignedAt" TIMESTAMP(3),
    "ownerSignatureName" TEXT,
    "ownerSignedAt" TIMESTAMP(3),
    "keysHandedOverAt" TIMESTAMP(3),
    "additionalCharges" JSONB NOT NULL DEFAULT '[]',
    "utilitiesIncluded" JSONB NOT NULL DEFAULT '[]',
    "leaseRules" JSONB NOT NULL DEFAULT '{}',
    "replacesLeaseId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Lease_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecurityDepositEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "kind" "SecurityDepositEventKind" NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "transactionId" TEXT,
    "pairedEventId" TEXT,
    "evidence" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SecurityDepositEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Tenant" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clerkUserId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "emergencyName" TEXT,
    "emergencyPhone" TEXT,
    "portalInviteStatus" "PortalInviteStatus" NOT NULL DEFAULT 'NONE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Tenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TenantFile" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "leaseId" TEXT,
    "fileType" "TenantFileType" NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileUrl" TEXT NOT NULL,
    "fileSize" INTEGER,
    "notes" TEXT,
    "uploadedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TenantFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "subject" TEXT,
    "senderRole" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "attachmentUrl" TEXT,
    "attachmentName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MaintenanceRequest" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "tenantId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "priority" "MaintenancePriority" NOT NULL DEFAULT 'MEDIUM',
    "status" "MaintenanceStatus" NOT NULL DEFAULT 'OPEN',
    "scheduledDate" TIMESTAMP(3),
    "completedDate" TIMESTAMP(3),
    "cost" DECIMAL(10,2),
    "vendorName" TEXT,
    "transactionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MaintenanceRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Applicant" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "propertyProfileId" TEXT NOT NULL,
    "unitId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "status" "ApplicantStatus" NOT NULL DEFAULT 'INQUIRY',
    "source" TEXT,
    "desiredMoveIn" TIMESTAMP(3),
    "desiredRent" DECIMAL(10,2),
    "currentEmployer" TEXT,
    "annualIncome" DECIMAL(12,2),
    "notes" TEXT,
    "creditScore" INTEGER,
    "backgroundCheck" TEXT,
    "references" JSONB,
    "listingId" TEXT,
    "applicationData" JSONB,
    "screeningConsentAt" TIMESTAMP(3),
    "screeningConsentIp" TEXT,
    "screeningRequestId" TEXT,
    "screeningProvider" TEXT,
    "screeningReportUrl" TEXT,
    "convertedToTenantId" TEXT,
    "convertedAt" TIMESTAMP(3),
    "rejectedAt" TIMESTAMP(3),
    "rejectedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Applicant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApplicantDocument" (
    "id" TEXT NOT NULL,
    "applicantId" TEXT NOT NULL,
    "fileType" TEXT NOT NULL,
    "requestLabel" TEXT,
    "status" TEXT NOT NULL DEFAULT 'uploaded',
    "uploadToken" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "fileName" TEXT NOT NULL DEFAULT '',
    "fileUrl" TEXT NOT NULL DEFAULT '',
    "fileSize" INTEGER,
    "notes" TEXT,
    "uploadedBy" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApplicantDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Listing" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "monthlyRent" DECIMAL(10,2) NOT NULL,
    "availableDate" TIMESTAMP(3),
    "petPolicy" TEXT,
    "photos" JSONB NOT NULL DEFAULT '[]',
    "amenities" TEXT,
    "publicSlug" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "applicationFee" DECIMAL(10,2),
    "screeningFee" DECIMAL(10,2),
    "requiredDocs" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Listing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Showing" (
    "id" TEXT NOT NULL,
    "applicantId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "durationMin" INTEGER NOT NULL DEFAULT 30,
    "status" "ShowingStatus" NOT NULL DEFAULT 'PROPOSED',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Showing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Quote" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "clientProfileId" TEXT NOT NULL,
    "quoteNumber" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" "QuoteStatus" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "validUntil" TIMESTAMP(3),
    "paymentSchedule" JSONB,
    "scopeNotes" TEXT,
    "terms" TEXT,
    "notes" TEXT,
    "totalCost" DECIMAL(12,2),
    "totalQuoted" DECIMAL(12,2),
    "previousVersionId" TEXT,
    "parentQuoteId" TEXT,
    "isAmendment" BOOLEAN NOT NULL DEFAULT false,
    "rootQuoteId" TEXT,
    "overrides" JSONB,
    "sentAt" TIMESTAMP(3),
    "sentTo" TEXT,
    "signedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Quote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuoteSection" (
    "id" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuoteSection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuoteLineItem" (
    "id" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(10,3) NOT NULL,
    "unit" TEXT,
    "unitPrice" DECIMAL(10,2) NOT NULL,
    "costRate" DECIMAL(10,2),
    "tags" TEXT[],
    "internalNotes" TEXT,
    "riskLevel" TEXT,
    "priceManual" BOOLEAN NOT NULL DEFAULT false,
    "isOptional" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "marginPercent" DECIMAL(5,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuoteLineItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarginRule" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tag" TEXT NOT NULL,
    "marginPct" DECIMAL(5,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarginRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceItem" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "unit" TEXT,
    "defaultRate" DECIMAL(10,2) NOT NULL,
    "defaultCostRate" DECIMAL(10,2),
    "tags" TEXT[],
    "groupName" TEXT,
    "generationId" TEXT,
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuoteTemplate" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sections" JSONB NOT NULL,
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuoteTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Receipt" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "transactionId" TEXT,
    "workspaceId" TEXT,
    "status" "ReceiptStatus" NOT NULL DEFAULT 'PROCESSING',
    "source" "ReceiptSource" NOT NULL DEFAULT 'UPLOAD',
    "inboundEmailId" TEXT,
    "originalFileKey" TEXT,
    "thumbnailUrl" TEXT,
    "ocrMarkdown" TEXT,
    "extractedData" JSONB,
    "originalHash" TEXT NOT NULL,
    "originalSizeKb" INTEGER NOT NULL,
    "mimeType" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Receipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboundReceiptAlias" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenCipher" TEXT NOT NULL,
    "previousTokenHash" TEXT,
    "previousValidUntil" TIMESTAMP(3),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InboundReceiptAlias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboundEmail" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "providerEmailId" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "fromAddress" TEXT NOT NULL,
    "subject" TEXT,
    "senderTrust" "SenderTrust" NOT NULL,
    "status" "InboundEmailStatus" NOT NULL DEFAULT 'RECEIVED',
    "ignoredReason" TEXT,
    "attachmentCount" INTEGER NOT NULL DEFAULT 0,
    "receiptCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InboundEmail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Vendor" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "taxId" TEXT,
    "specialty" TEXT,
    "notes" TEXT,
    "taxClassification" "VendorTaxClassification" NOT NULL DEFAULT 'UNKNOWN',
    "isAttorney" BOOLEAN NOT NULL DEFAULT false,
    "is1099Trackable" BOOLEAN NOT NULL DEFAULT true,
    "mailingAddress" TEXT,
    "taxIdCipher" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Vendor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VendorDocument" (
    "id" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "fileType" "VendorDocumentType" NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileUrl" TEXT NOT NULL,
    "fileSize" INTEGER,
    "expiresAt" TIMESTAMP(3),
    "notes" TEXT,
    "uploadedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VendorDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkOrder" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "vendorId" TEXT,
    "jobId" TEXT,
    "maintenanceRequestId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "agreedCost" DECIMAL(12,2),
    "status" "WorkOrderStatus" NOT NULL DEFAULT 'OPEN',
    "scheduledDate" TIMESTAMP(3),
    "completedDate" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Bill" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workOrderId" TEXT,
    "projectId" TEXT,
    "source" "BillSource" NOT NULL DEFAULT 'WORK_ORDER',
    "vendorId" TEXT NOT NULL,
    "billNumber" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "issueDate" TIMESTAMP(3) NOT NULL,
    "dueDate" TIMESTAMP(3),
    "status" "BillStatus" NOT NULL DEFAULT 'RECEIVED',
    "fileUrl" TEXT,
    "fileName" TEXT,
    "notes" TEXT,
    "transactionId" TEXT,
    "paidDate" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Bill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FxRate" (
    "id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "base" TEXT NOT NULL,
    "quote" TEXT NOT NULL,
    "rate" DECIMAL(10,6) NOT NULL,
    "isOfficial" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FxRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentUsage" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL,
    "outputTokens" INTEGER NOT NULL,
    "toolRounds" INTEGER NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BackgroundJob" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "BackgroundJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankImportSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "bankKey" TEXT NOT NULL,
    "dateFrom" TEXT NOT NULL,
    "dateTo" TEXT NOT NULL,
    "status" "BankImportStatus" NOT NULL DEFAULT 'QUEUED',
    "needsUserReason" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "workerId" TEXT,
    "heartbeatAt" TIMESTAMP(3),
    "browserRegion" TEXT,
    "browserId" TEXT,
    "liveUrlEnc" TEXT,
    "rememberBrowser" BOOLEAN NOT NULL DEFAULT true,
    "importedCount" INTEGER,
    "skippedCount" INTEGER,
    "startedAt" TIMESTAMP(3),
    "capturedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BankImportSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankImportEvent" (
    "id" SERIAL NOT NULL,
    "sessionId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BankImportEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankImportCommand" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BankImportCommand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankImportArtifact" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "content" BYTEA,
    "purgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BankImportArtifact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankBrowserProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "bankKey" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BankBrowserProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankImportPlaybook" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "bankKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "steps" JSONB NOT NULL,
    "successCount" INTEGER NOT NULL DEFAULT 0,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "lastSuccessAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BankImportPlaybook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaxClose" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "projectId" TEXT,
    "taxYear" INTEGER NOT NULL,
    "filingOwner" TEXT,
    "propertyOwners" JSONB,
    "accountIds" TEXT[],
    "status" "TaxCloseStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaxClose_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OverheadProrationPolicy" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "taxCloseId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "method" "ProrationMethod" NOT NULL,
    "targetWorkspaceIds" TEXT[],
    "customWeights" JSONB,
    "timeWeighted" BOOLEAN NOT NULL DEFAULT true,
    "includeLand" BOOLEAN NOT NULL DEFAULT false,
    "updatedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OverheadProrationPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaxIntakeProfile" (
    "userId" TEXT NOT NULL,
    "taxYear" INTEGER NOT NULL,
    "revision" TEXT NOT NULL,
    "answers" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaxIntakeProfile_pkey" PRIMARY KEY ("userId","taxYear")
);

-- CreateTable
CREATE TABLE "TaxCloseReviewProgress" (
    "closeId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "state" JSONB NOT NULL,

    CONSTRAINT "TaxCloseReviewProgress_pkey" PRIMARY KEY ("closeId")
);

-- CreateTable
CREATE TABLE "StatementPeriod" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "closeId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "openingBalance" DECIMAL(14,2) NOT NULL,
    "closingBalance" DECIMAL(14,2) NOT NULL,
    "statementActivity" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "status" "StatementPeriodStatus" NOT NULL DEFAULT 'UNVERIFIED',
    "attestationKind" "StatementAttestationKind",
    "attestationNote" TEXT,
    "attestedAt" TIMESTAMP(3),
    "attestedVia" TEXT,
    "sourceEvidence" TEXT,
    "reviewedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StatementPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayeeMergeReceipt" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "previewHash" TEXT NOT NULL,
    "targetPayeeId" TEXT NOT NULL,
    "targetPayeeName" TEXT NOT NULL,
    "sourcePayeeIds" TEXT[],
    "sourcePayeeNames" TEXT[],
    "mergedCount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayeeMergeReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatementLine" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "reference" TEXT,
    "transactionId" TEXT,
    "evidenceRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatementLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TimingItem" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "state" "TimingItemState" NOT NULL DEFAULT 'OUTSTANDING',
    "clearedTransactionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TimingItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AllocationBatch" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "closeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" TEXT NOT NULL,
    "payloadVersion" INTEGER NOT NULL,
    "reviewVersion" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "selectedCount" INTEGER NOT NULL,
    "exceptionCount" INTEGER NOT NULL,
    "state" "AllocationBatchState" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "purgeAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "resolvedByUserId" TEXT,
    "revertedAt" TIMESTAMP(3),

    CONSTRAINT "AllocationBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetiredAllocationBatchRequest" (
    "userId" TEXT NOT NULL,
    "requestId" UUID NOT NULL,

    CONSTRAINT "RetiredAllocationBatchRequest_pkey" PRIMARY KEY ("userId","requestId")
);

-- CreateTable
CREATE TABLE "PeriodLock" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lockedThroughDate" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PeriodLock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PeriodLockEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "previousDate" DATE,
    "newDate" DATE,
    "reason" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PeriodLockEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PeriodLockEpoch" (
    "userId" TEXT NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "PeriodLockEpoch_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "AllocationSet" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "closeId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "currency" TEXT NOT NULL,
    "sourceAmount" DECIMAL(14,2) NOT NULL,
    "idempotencyKey" TEXT,
    "reviewerUserId" TEXT,
    "batchId" UUID,
    "derivedCategoryId" TEXT,
    "derivedWorkspaceId" TEXT,
    "sourceSplitRevision" INTEGER,
    "supersededById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AllocationSet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AllocationLine" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "setId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "splitId" TEXT,
    "treatment" "AllocationTreatment" NOT NULL,
    "projectId" TEXT,
    "filingOwner" TEXT,
    "tenantRef" TEXT,
    "depositRef" TEXT,
    "evidenceRef" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AllocationLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MovementMatch" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "closeId" TEXT NOT NULL,
    "kind" "MovementMatchKind" NOT NULL,
    "fromTransactionId" TEXT NOT NULL,
    "toTransactionId" TEXT NOT NULL,
    "matchedAmount" DECIMAL(14,2) NOT NULL,
    "remainderAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "reviewerUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MovementMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CloseSnapshot" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "closeId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "contentHash" TEXT NOT NULL,
    "scope" JSONB NOT NULL,
    "sourceVersions" JSONB NOT NULL,
    "allocationVersions" JSONB NOT NULL,
    "taxMapVersion" TEXT NOT NULL,
    "totals" JSONB NOT NULL,
    "unresolvedItems" JSONB NOT NULL,
    "evidenceRefs" JSONB NOT NULL,
    "isDraft" BOOLEAN NOT NULL DEFAULT true,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CloseSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountBalanceAnchor" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "balance" DECIMAL(14,2) NOT NULL,
    "source" "BalanceSource" NOT NULL,
    "evidence" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountBalanceAnchor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Debt" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "projectId" TEXT,
    "creditor" TEXT NOT NULL,
    "kind" "DebtKind" NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "originalAmount" DECIMAL(14,2),
    "originationDate" DATE,
    "interestRatePct" DECIMAL(6,3),
    "monthlyPayment" DECIMAL(14,2),
    "maturityDate" DATE,
    "collateral" TEXT,
    "status" "DebtStatus" NOT NULL DEFAULT 'CURRENT',
    "toBeRefinanced" BOOLEAN NOT NULL DEFAULT false,
    "interest1098" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Debt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DebtBalance" (
    "id" TEXT NOT NULL,
    "debtId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "balance" DECIMAL(14,2) NOT NULL,
    "evidence" TEXT,

    CONSTRAINT "DebtBalance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DebtPaymentRule" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "debtId" TEXT NOT NULL,
    "matchAccountId" TEXT,
    "matchPayeeId" TEXT,
    "matchDescription" TEXT,
    "scheduledPayment" DECIMAL(14,2) NOT NULL,
    "principalCategoryId" TEXT NOT NULL,
    "interestCategoryId" TEXT NOT NULL,
    "escrowMode" "EscrowMode" NOT NULL DEFAULT 'NONE',
    "scheduledEscrow" DECIMAL(14,2),
    "escrowCategoryId" TEXT,
    "projectId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DebtPaymentRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EscrowEntry" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "debtId" TEXT NOT NULL,
    "projectId" TEXT,
    "date" DATE NOT NULL,
    "kind" "EscrowEntryKind" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "sourceSplitId" TEXT,
    "evidence" TEXT,
    "provenance" TEXT NOT NULL DEFAULT 'APP',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EscrowEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EscrowBalanceAnchor" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "debtId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "balance" DECIMAL(14,2) NOT NULL,
    "evidence" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EscrowBalanceAnchor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DebtSplitBatch" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "debtId" TEXT NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" TEXT NOT NULL,
    "payloadVersion" INTEGER NOT NULL,
    "reviewVersion" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "selectedCount" INTEGER NOT NULL,
    "changedCount" INTEGER NOT NULL,
    "state" "DebtSplitBatchState" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "purgeAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "resolvedByUserId" TEXT,

    CONSTRAINT "DebtSplitBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetiredDebtSplitBatchRequest" (
    "userId" TEXT NOT NULL,
    "requestId" UUID NOT NULL,

    CONSTRAINT "RetiredDebtSplitBatchRequest_pkey" PRIMARY KEY ("userId","requestId")
);

-- CreateTable
CREATE TABLE "BalanceItem" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "projectId" TEXT,
    "kind" "BalanceItemKind" NOT NULL,
    "label" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "evidence" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BalanceItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FixedAsset" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "projectId" TEXT,
    "name" TEXT NOT NULL,
    "assetClass" "FixedAssetClass" NOT NULL,
    "method" "DepreciationMethod" NOT NULL,
    "convention" "DepreciationConvention" NOT NULL,
    "recoveryMonths" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "placedInServiceDate" DATE NOT NULL,
    "costBasis" DECIMAL(14,2) NOT NULL,
    "bonusPct" INTEGER NOT NULL DEFAULT 0,
    "section179" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "electionSource" TEXT,
    "priorAccumulatedDepreciation" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "priorAsOfDate" DATE,
    "disposedDate" DATE,
    "saleProceeds" DECIMAL(14,2),
    "provenance" TEXT NOT NULL,
    "evidence" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FixedAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FixedAssetSource" (
    "id" TEXT NOT NULL,
    "fixedAssetId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lineKey" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "splitId" TEXT,
    "amount" DECIMAL(14,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FixedAssetSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DepreciationEntry" (
    "id" TEXT NOT NULL,
    "fixedAssetId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "basis" TEXT NOT NULL,
    "postedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DepreciationEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MileageTrip" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "projectId" TEXT,
    "date" DATE NOT NULL,
    "origin" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "miles" DECIMAL(8,2) NOT NULL,
    "roundTrip" BOOLEAN NOT NULL DEFAULT false,
    "vehicleLabel" TEXT NOT NULL,
    "recordedAs" TEXT NOT NULL,
    "provenance" TEXT NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MileageTrip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancialStatementSet" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "entityName" TEXT NOT NULL,
    "basis" TEXT NOT NULL DEFAULT 'CASH',
    "fiscalYear" INTEGER NOT NULL,
    "asOfDate" DATE NOT NULL,
    "currency" TEXT NOT NULL,
    "accountIds" TEXT[],
    "personalWorkspaceIds" TEXT[],
    "comparatives" TEXT[],
    "includeDepreciation" BOOLEAN NOT NULL DEFAULT false,
    "waivers" JSONB NOT NULL DEFAULT '[]',
    "varianceNotes" JSONB NOT NULL DEFAULT '[]',
    "status" "StatementSetStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinancialStatementSet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancialStatementSnapshot" (
    "id" TEXT NOT NULL,
    "setId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "contentHash" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "isDraft" BOOLEAN NOT NULL DEFAULT true,
    "attestation" JSONB,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinancialStatementSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Account_userId_idx" ON "Account"("userId");

-- CreateIndex
CREATE INDEX "CategoryGroup_userId_idx" ON "CategoryGroup"("userId");

-- CreateIndex
CREATE INDEX "Category_userId_idx" ON "Category"("userId");

-- CreateIndex
CREATE INDEX "Payee_userId_idx" ON "Payee"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Payee_userId_name_key" ON "Payee"("userId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Transaction_duplicateHash_key" ON "Transaction"("duplicateHash");

-- CreateIndex
CREATE INDEX "Transaction_accountId_date_idx" ON "Transaction"("accountId", "date");

-- CreateIndex
CREATE INDEX "Transaction_categoryId_idx" ON "Transaction"("categoryId");

-- CreateIndex
CREATE INDEX "Transaction_payeeId_idx" ON "Transaction"("payeeId");

-- CreateIndex
CREATE INDEX "Transaction_projectId_idx" ON "Transaction"("projectId");

-- CreateIndex
CREATE INDEX "TransactionSplit_transactionId_idx" ON "TransactionSplit"("transactionId");

-- CreateIndex
CREATE INDEX "TransactionSplit_userId_projectId_idx" ON "TransactionSplit"("userId", "projectId");

-- CreateIndex
CREATE INDEX "TransactionSplit_userId_categoryId_idx" ON "TransactionSplit"("userId", "categoryId");

-- CreateIndex
CREATE INDEX "LedgerChangeSet_userId_createdAt_idx" ON "LedgerChangeSet"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "LedgerChangeSet_purgeAt_id_idx" ON "LedgerChangeSet"("purgeAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerChangeSet_userId_requestId_key" ON "LedgerChangeSet"("userId", "requestId");

-- CreateIndex
CREATE INDEX "PropertyChangeIntent_userId_createdAt_idx" ON "PropertyChangeIntent"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "PropertyChangeIntent_purgeAt_id_idx" ON "PropertyChangeIntent"("purgeAt", "id");

-- CreateIndex
CREATE INDEX "PropertyChangeIntent_transactionId_idx" ON "PropertyChangeIntent"("transactionId");

-- CreateIndex
CREATE INDEX "ImportProfile_userId_idx" ON "ImportProfile"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ImportProfile_userId_signature_key" ON "ImportProfile"("userId", "signature");

-- CreateIndex
CREATE INDEX "CategorizationRule_userId_idx" ON "CategorizationRule"("userId");

-- CreateIndex
CREATE INDEX "RuleSuggestion_userId_status_idx" ON "RuleSuggestion"("userId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "BankPlaybook_accountId_key" ON "BankPlaybook"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "EncryptedCredential_accountId_key" ON "EncryptedCredential"("accountId");

-- CreateIndex
CREATE INDEX "SyncJob_accountId_idx" ON "SyncJob"("accountId");

-- CreateIndex
CREATE INDEX "Project_userId_idx" ON "Project"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Project_userId_slug_key" ON "Project"("userId", "slug");

-- CreateIndex
CREATE INDEX "TimeEntry_workspaceId_idx" ON "TimeEntry"("workspaceId");

-- CreateIndex
CREATE INDEX "TimeEntry_userId_idx" ON "TimeEntry"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientProfile_projectId_key" ON "ClientProfile"("projectId");

-- CreateIndex
CREATE INDEX "Job_clientProfileId_idx" ON "Job"("clientProfileId");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_replacesInvoiceId_key" ON "Invoice"("replacesInvoiceId");

-- CreateIndex
CREATE INDEX "Invoice_clientProfileId_idx" ON "Invoice"("clientProfileId");

-- CreateIndex
CREATE INDEX "Invoice_leaseId_idx" ON "Invoice"("leaseId");

-- CreateIndex
CREATE INDEX "Invoice_tenantId_idx" ON "Invoice"("tenantId");

-- CreateIndex
CREATE INDEX "Invoice_applicantId_idx" ON "Invoice"("applicantId");

-- CreateIndex
CREATE INDEX "Invoice_quoteId_idx" ON "Invoice"("quoteId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceLineItem_receiptId_key" ON "InvoiceLineItem"("receiptId");

-- CreateIndex
CREATE INDEX "InvoiceLineItem_invoiceId_idx" ON "InvoiceLineItem"("invoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoicePayment_transactionId_key" ON "InvoicePayment"("transactionId");

-- CreateIndex
CREATE INDEX "InvoicePayment_invoiceId_idx" ON "InvoicePayment"("invoiceId");

-- CreateIndex
CREATE INDEX "InvoicePaymentSuggestion_userId_status_idx" ON "InvoicePaymentSuggestion"("userId", "status");

-- CreateIndex
CREATE INDEX "InvoicePaymentSuggestion_transactionId_idx" ON "InvoicePaymentSuggestion"("transactionId");

-- CreateIndex
CREATE INDEX "InvoicePaymentSuggestion_invoiceId_idx" ON "InvoicePaymentSuggestion"("invoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "PropertyProfile_projectId_key" ON "PropertyProfile"("projectId");

-- CreateIndex
CREATE INDEX "Unit_propertyProfileId_idx" ON "Unit"("propertyProfileId");

-- CreateIndex
CREATE UNIQUE INDEX "Lease_signingToken_key" ON "Lease"("signingToken");

-- CreateIndex
CREATE UNIQUE INDEX "Lease_replacesLeaseId_key" ON "Lease"("replacesLeaseId");

-- CreateIndex
CREATE INDEX "Lease_unitId_idx" ON "Lease"("unitId");

-- CreateIndex
CREATE INDEX "Lease_tenantId_idx" ON "Lease"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "SecurityDepositEvent_transactionId_key" ON "SecurityDepositEvent"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "SecurityDepositEvent_pairedEventId_key" ON "SecurityDepositEvent"("pairedEventId");

-- CreateIndex
CREATE INDEX "SecurityDepositEvent_userId_leaseId_date_idx" ON "SecurityDepositEvent"("userId", "leaseId", "date");

-- CreateIndex
CREATE INDEX "SecurityDepositEvent_userId_projectId_date_idx" ON "SecurityDepositEvent"("userId", "projectId", "date");

-- CreateIndex
CREATE INDEX "Tenant_userId_idx" ON "Tenant"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Tenant_userId_email_key" ON "Tenant"("userId", "email");

-- CreateIndex
CREATE INDEX "Message_tenantId_unitId_idx" ON "Message"("tenantId", "unitId");

-- CreateIndex
CREATE INDEX "MaintenanceRequest_unitId_idx" ON "MaintenanceRequest"("unitId");

-- CreateIndex
CREATE UNIQUE INDEX "Applicant_convertedToTenantId_key" ON "Applicant"("convertedToTenantId");

-- CreateIndex
CREATE INDEX "Applicant_userId_idx" ON "Applicant"("userId");

-- CreateIndex
CREATE INDEX "Applicant_propertyProfileId_idx" ON "Applicant"("propertyProfileId");

-- CreateIndex
CREATE INDEX "Applicant_status_idx" ON "Applicant"("status");

-- CreateIndex
CREATE UNIQUE INDEX "ApplicantDocument_uploadToken_key" ON "ApplicantDocument"("uploadToken");

-- CreateIndex
CREATE INDEX "ApplicantDocument_applicantId_idx" ON "ApplicantDocument"("applicantId");

-- CreateIndex
CREATE INDEX "ApplicantDocument_uploadToken_idx" ON "ApplicantDocument"("uploadToken");

-- CreateIndex
CREATE UNIQUE INDEX "Listing_publicSlug_key" ON "Listing"("publicSlug");

-- CreateIndex
CREATE INDEX "Listing_userId_idx" ON "Listing"("userId");

-- CreateIndex
CREATE INDEX "Listing_unitId_idx" ON "Listing"("unitId");

-- CreateIndex
CREATE INDEX "Showing_applicantId_idx" ON "Showing"("applicantId");

-- CreateIndex
CREATE INDEX "Showing_unitId_idx" ON "Showing"("unitId");

-- CreateIndex
CREATE UNIQUE INDEX "Quote_previousVersionId_key" ON "Quote"("previousVersionId");

-- CreateIndex
CREATE INDEX "Quote_jobId_idx" ON "Quote"("jobId");

-- CreateIndex
CREATE INDEX "Quote_clientProfileId_idx" ON "Quote"("clientProfileId");

-- CreateIndex
CREATE INDEX "Quote_rootQuoteId_idx" ON "Quote"("rootQuoteId");

-- CreateIndex
CREATE INDEX "QuoteSection_quoteId_idx" ON "QuoteSection"("quoteId");

-- CreateIndex
CREATE INDEX "QuoteLineItem_sectionId_idx" ON "QuoteLineItem"("sectionId");

-- CreateIndex
CREATE INDEX "MarginRule_userId_idx" ON "MarginRule"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "MarginRule_userId_tag_key" ON "MarginRule"("userId", "tag");

-- CreateIndex
CREATE INDEX "ServiceItem_userId_idx" ON "ServiceItem"("userId");

-- CreateIndex
CREATE INDEX "QuoteTemplate_userId_idx" ON "QuoteTemplate"("userId");

-- CreateIndex
CREATE INDEX "Receipt_userId_idx" ON "Receipt"("userId");

-- CreateIndex
CREATE INDEX "Receipt_transactionId_idx" ON "Receipt"("transactionId");

-- CreateIndex
CREATE INDEX "Receipt_workspaceId_idx" ON "Receipt"("workspaceId");

-- CreateIndex
CREATE INDEX "Receipt_userId_status_idx" ON "Receipt"("userId", "status");

-- CreateIndex
CREATE INDEX "Receipt_userId_originalHash_idx" ON "Receipt"("userId", "originalHash");

-- CreateIndex
CREATE UNIQUE INDEX "InboundReceiptAlias_userId_key" ON "InboundReceiptAlias"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "InboundReceiptAlias_tokenHash_key" ON "InboundReceiptAlias"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "InboundReceiptAlias_previousTokenHash_key" ON "InboundReceiptAlias"("previousTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "InboundEmail_providerEmailId_key" ON "InboundEmail"("providerEmailId");

-- CreateIndex
CREATE INDEX "InboundEmail_userId_receivedAt_idx" ON "InboundEmail"("userId", "receivedAt");

-- CreateIndex
CREATE INDEX "Vendor_userId_idx" ON "Vendor"("userId");

-- CreateIndex
CREATE INDEX "VendorDocument_vendorId_idx" ON "VendorDocument"("vendorId");

-- CreateIndex
CREATE INDEX "WorkOrder_userId_idx" ON "WorkOrder"("userId");

-- CreateIndex
CREATE INDEX "WorkOrder_workspaceId_idx" ON "WorkOrder"("workspaceId");

-- CreateIndex
CREATE INDEX "WorkOrder_jobId_idx" ON "WorkOrder"("jobId");

-- CreateIndex
CREATE INDEX "WorkOrder_maintenanceRequestId_idx" ON "WorkOrder"("maintenanceRequestId");

-- CreateIndex
CREATE INDEX "WorkOrder_vendorId_idx" ON "WorkOrder"("vendorId");

-- CreateIndex
CREATE UNIQUE INDEX "Bill_transactionId_key" ON "Bill"("transactionId");

-- CreateIndex
CREATE INDEX "Bill_workOrderId_idx" ON "Bill"("workOrderId");

-- CreateIndex
CREATE INDEX "Bill_vendorId_idx" ON "Bill"("vendorId");

-- CreateIndex
CREATE INDEX "Bill_userId_status_idx" ON "Bill"("userId", "status");

-- CreateIndex
CREATE INDEX "Bill_projectId_idx" ON "Bill"("projectId");

-- CreateIndex
CREATE INDEX "FxRate_month_idx" ON "FxRate"("month");

-- CreateIndex
CREATE UNIQUE INDEX "FxRate_month_base_quote_key" ON "FxRate"("month", "base", "quote");

-- CreateIndex
CREATE INDEX "AgentUsage_userId_createdAt_idx" ON "AgentUsage"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "BackgroundJob_status_createdAt_idx" ON "BackgroundJob"("status", "createdAt");

-- CreateIndex
CREATE INDEX "BackgroundJob_userId_createdAt_idx" ON "BackgroundJob"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "BankImportSession_userId_createdAt_idx" ON "BankImportSession"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "BankImportSession_status_idx" ON "BankImportSession"("status");

-- CreateIndex
CREATE INDEX "BankImportEvent_sessionId_id_idx" ON "BankImportEvent"("sessionId", "id");

-- CreateIndex
CREATE INDEX "BankImportCommand_sessionId_consumedAt_idx" ON "BankImportCommand"("sessionId", "consumedAt");

-- CreateIndex
CREATE UNIQUE INDEX "BankImportArtifact_sessionId_sha256_key" ON "BankImportArtifact"("sessionId", "sha256");

-- CreateIndex
CREATE UNIQUE INDEX "BankBrowserProfile_userId_bankKey_region_key" ON "BankBrowserProfile"("userId", "bankKey", "region");

-- CreateIndex
CREATE UNIQUE INDEX "BankImportPlaybook_userId_bankKey_key" ON "BankImportPlaybook"("userId", "bankKey");

-- CreateIndex
CREATE INDEX "TaxClose_userId_taxYear_idx" ON "TaxClose"("userId", "taxYear");

-- CreateIndex
CREATE INDEX "TaxClose_projectId_idx" ON "TaxClose"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "OverheadProrationPolicy_taxCloseId_key" ON "OverheadProrationPolicy"("taxCloseId");

-- CreateIndex
CREATE INDEX "OverheadProrationPolicy_userId_idx" ON "OverheadProrationPolicy"("userId");

-- CreateIndex
CREATE INDEX "StatementPeriod_userId_idx" ON "StatementPeriod"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "StatementPeriod_closeId_accountId_period_key" ON "StatementPeriod"("closeId", "accountId", "period");

-- CreateIndex
CREATE INDEX "PayeeMergeReceipt_userId_idx" ON "PayeeMergeReceipt"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "PayeeMergeReceipt_userId_idempotencyKey_key" ON "PayeeMergeReceipt"("userId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "StatementLine_periodId_idx" ON "StatementLine"("periodId");

-- CreateIndex
CREATE INDEX "StatementLine_userId_idx" ON "StatementLine"("userId");

-- CreateIndex
CREATE INDEX "StatementLine_transactionId_idx" ON "StatementLine"("transactionId");

-- CreateIndex
CREATE INDEX "TimingItem_periodId_idx" ON "TimingItem"("periodId");

-- CreateIndex
CREATE INDEX "TimingItem_userId_idx" ON "TimingItem"("userId");

-- CreateIndex
CREATE INDEX "AllocationBatch_closeId_createdAt_idx" ON "AllocationBatch"("closeId", "createdAt");

-- CreateIndex
CREATE INDEX "AllocationBatch_userId_createdAt_idx" ON "AllocationBatch"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AllocationBatch_purgeAt_id_idx" ON "AllocationBatch"("purgeAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AllocationBatch_userId_requestId_key" ON "AllocationBatch"("userId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "PeriodLock_userId_key" ON "PeriodLock"("userId");

-- CreateIndex
CREATE INDEX "PeriodLockEvent_userId_createdAt_idx" ON "PeriodLockEvent"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AllocationSet_userId_idx" ON "AllocationSet"("userId");

-- CreateIndex
CREATE INDEX "AllocationSet_closeId_idx" ON "AllocationSet"("closeId");

-- CreateIndex
CREATE INDEX "AllocationSet_transactionId_isActive_idx" ON "AllocationSet"("transactionId", "isActive");

-- CreateIndex
CREATE INDEX "AllocationSet_batchId_idx" ON "AllocationSet"("batchId");

-- CreateIndex
CREATE UNIQUE INDEX "AllocationSet_closeId_transactionId_version_key" ON "AllocationSet"("closeId", "transactionId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "AllocationSet_userId_idempotencyKey_key" ON "AllocationSet"("userId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "AllocationLine_setId_idx" ON "AllocationLine"("setId");

-- CreateIndex
CREATE INDEX "AllocationLine_userId_idx" ON "AllocationLine"("userId");

-- CreateIndex
CREATE INDEX "MovementMatch_closeId_idx" ON "MovementMatch"("closeId");

-- CreateIndex
CREATE INDEX "MovementMatch_userId_idx" ON "MovementMatch"("userId");

-- CreateIndex
CREATE INDEX "MovementMatch_fromTransactionId_idx" ON "MovementMatch"("fromTransactionId");

-- CreateIndex
CREATE INDEX "MovementMatch_toTransactionId_idx" ON "MovementMatch"("toTransactionId");

-- CreateIndex
CREATE INDEX "CloseSnapshot_userId_idx" ON "CloseSnapshot"("userId");

-- CreateIndex
CREATE INDEX "CloseSnapshot_contentHash_idx" ON "CloseSnapshot"("contentHash");

-- CreateIndex
CREATE UNIQUE INDEX "CloseSnapshot_closeId_revision_key" ON "CloseSnapshot"("closeId", "revision");

-- CreateIndex
CREATE INDEX "AccountBalanceAnchor_userId_idx" ON "AccountBalanceAnchor"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "AccountBalanceAnchor_accountId_date_key" ON "AccountBalanceAnchor"("accountId", "date");

-- CreateIndex
CREATE INDEX "Debt_userId_idx" ON "Debt"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "DebtBalance_debtId_date_key" ON "DebtBalance"("debtId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "DebtPaymentRule_debtId_key" ON "DebtPaymentRule"("debtId");

-- CreateIndex
CREATE INDEX "DebtPaymentRule_userId_idx" ON "DebtPaymentRule"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "EscrowEntry_sourceSplitId_key" ON "EscrowEntry"("sourceSplitId");

-- CreateIndex
CREATE INDEX "EscrowEntry_userId_debtId_date_idx" ON "EscrowEntry"("userId", "debtId", "date");

-- CreateIndex
CREATE INDEX "EscrowEntry_projectId_date_idx" ON "EscrowEntry"("projectId", "date");

-- CreateIndex
CREATE INDEX "EscrowBalanceAnchor_userId_debtId_date_idx" ON "EscrowBalanceAnchor"("userId", "debtId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "EscrowBalanceAnchor_debtId_date_key" ON "EscrowBalanceAnchor"("debtId", "date");

-- CreateIndex
CREATE INDEX "DebtSplitBatch_debtId_createdAt_idx" ON "DebtSplitBatch"("debtId", "createdAt");

-- CreateIndex
CREATE INDEX "DebtSplitBatch_userId_createdAt_idx" ON "DebtSplitBatch"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "DebtSplitBatch_purgeAt_id_idx" ON "DebtSplitBatch"("purgeAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "DebtSplitBatch_userId_requestId_key" ON "DebtSplitBatch"("userId", "requestId");

-- CreateIndex
CREATE INDEX "BalanceItem_userId_kind_idx" ON "BalanceItem"("userId", "kind");

-- CreateIndex
CREATE INDEX "FixedAsset_userId_projectId_idx" ON "FixedAsset"("userId", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "FixedAssetSource_lineKey_key" ON "FixedAssetSource"("lineKey");

-- CreateIndex
CREATE INDEX "FixedAssetSource_transactionId_idx" ON "FixedAssetSource"("transactionId");

-- CreateIndex
CREATE INDEX "FixedAssetSource_userId_idx" ON "FixedAssetSource"("userId");

-- CreateIndex
CREATE INDEX "DepreciationEntry_userId_month_idx" ON "DepreciationEntry"("userId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "DepreciationEntry_fixedAssetId_month_key" ON "DepreciationEntry"("fixedAssetId", "month");

-- CreateIndex
CREATE INDEX "MileageTrip_userId_date_idx" ON "MileageTrip"("userId", "date");

-- CreateIndex
CREATE INDEX "MileageTrip_projectId_idx" ON "MileageTrip"("projectId");

-- CreateIndex
CREATE INDEX "FinancialStatementSet_userId_fiscalYear_idx" ON "FinancialStatementSet"("userId", "fiscalYear");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialStatementSnapshot_setId_revision_key" ON "FinancialStatementSnapshot"("setId", "revision");

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_institutionSchemaId_fkey" FOREIGN KEY ("institutionSchemaId") REFERENCES "InstitutionSchema"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Category" ADD CONSTRAINT "Category_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "CategoryGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payee" ADD CONSTRAINT "Payee_defaultCategoryId_fkey" FOREIGN KEY ("defaultCategoryId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payee" ADD CONSTRAINT "Payee_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "ImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_payeeId_fkey" FOREIGN KEY ("payeeId") REFERENCES "Payee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransactionSplit" ADD CONSTRAINT "TransactionSplit_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransactionSplit" ADD CONSTRAINT "TransactionSplit_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransactionSplit" ADD CONSTRAINT "TransactionSplit_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransactionSplit" ADD CONSTRAINT "TransactionSplit_debtId_fkey" FOREIGN KEY ("debtId") REFERENCES "Debt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportBatch" ADD CONSTRAINT "ImportBatch_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CategorizationRule" ADD CONSTRAINT "CategorizationRule_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CategorizationRule" ADD CONSTRAINT "CategorizationRule_payeeId_fkey" FOREIGN KEY ("payeeId") REFERENCES "Payee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CategorizationRule" ADD CONSTRAINT "CategorizationRule_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuleSuggestion" ADD CONSTRAINT "RuleSuggestion_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuleSuggestion" ADD CONSTRAINT "RuleSuggestion_payeeId_fkey" FOREIGN KEY ("payeeId") REFERENCES "Payee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankPlaybook" ADD CONSTRAINT "BankPlaybook_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EncryptedCredential" ADD CONSTRAINT "EncryptedCredential_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SyncJob" ADD CONSTRAINT "SyncJob_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientProfile" ADD CONSTRAINT "ClientProfile_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_clientProfileId_fkey" FOREIGN KEY ("clientProfileId") REFERENCES "ClientProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_clientProfileId_fkey" FOREIGN KEY ("clientProfileId") REFERENCES "ClientProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "Lease"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "Applicant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_replacesInvoiceId_fkey" FOREIGN KEY ("replacesInvoiceId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceLineItem" ADD CONSTRAINT "InvoiceLineItem_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceLineItem" ADD CONSTRAINT "InvoiceLineItem_maintenanceRequestId_fkey" FOREIGN KEY ("maintenanceRequestId") REFERENCES "MaintenanceRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceLineItem" ADD CONSTRAINT "InvoiceLineItem_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "Receipt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicePayment" ADD CONSTRAINT "InvoicePayment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicePayment" ADD CONSTRAINT "InvoicePayment_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicePaymentSuggestion" ADD CONSTRAINT "InvoicePaymentSuggestion_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicePaymentSuggestion" ADD CONSTRAINT "InvoicePaymentSuggestion_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyProfile" ADD CONSTRAINT "PropertyProfile_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Unit" ADD CONSTRAINT "Unit_propertyProfileId_fkey" FOREIGN KEY ("propertyProfileId") REFERENCES "PropertyProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lease" ADD CONSTRAINT "Lease_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lease" ADD CONSTRAINT "Lease_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lease" ADD CONSTRAINT "Lease_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "Applicant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lease" ADD CONSTRAINT "Lease_replacesLeaseId_fkey" FOREIGN KEY ("replacesLeaseId") REFERENCES "Lease"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityDepositEvent" ADD CONSTRAINT "SecurityDepositEvent_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "Lease"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityDepositEvent" ADD CONSTRAINT "SecurityDepositEvent_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TenantFile" ADD CONSTRAINT "TenantFile_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TenantFile" ADD CONSTRAINT "TenantFile_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "Lease"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MaintenanceRequest" ADD CONSTRAINT "MaintenanceRequest_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MaintenanceRequest" ADD CONSTRAINT "MaintenanceRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Applicant" ADD CONSTRAINT "Applicant_propertyProfileId_fkey" FOREIGN KEY ("propertyProfileId") REFERENCES "PropertyProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Applicant" ADD CONSTRAINT "Applicant_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Applicant" ADD CONSTRAINT "Applicant_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "Listing"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Applicant" ADD CONSTRAINT "Applicant_convertedToTenantId_fkey" FOREIGN KEY ("convertedToTenantId") REFERENCES "Tenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApplicantDocument" ADD CONSTRAINT "ApplicantDocument_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "Applicant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Listing" ADD CONSTRAINT "Listing_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Showing" ADD CONSTRAINT "Showing_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "Applicant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Showing" ADD CONSTRAINT "Showing_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_clientProfileId_fkey" FOREIGN KEY ("clientProfileId") REFERENCES "ClientProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_previousVersionId_fkey" FOREIGN KEY ("previousVersionId") REFERENCES "Quote"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_parentQuoteId_fkey" FOREIGN KEY ("parentQuoteId") REFERENCES "Quote"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuoteSection" ADD CONSTRAINT "QuoteSection_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuoteLineItem" ADD CONSTRAINT "QuoteLineItem_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "QuoteSection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_inboundEmailId_fkey" FOREIGN KEY ("inboundEmailId") REFERENCES "InboundEmail"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorDocument" ADD CONSTRAINT "VendorDocument_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_maintenanceRequestId_fkey" FOREIGN KEY ("maintenanceRequestId") REFERENCES "MaintenanceRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bill" ADD CONSTRAINT "Bill_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "WorkOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bill" ADD CONSTRAINT "Bill_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bill" ADD CONSTRAINT "Bill_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bill" ADD CONSTRAINT "Bill_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankImportSession" ADD CONSTRAINT "BankImportSession_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankImportEvent" ADD CONSTRAINT "BankImportEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "BankImportSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankImportCommand" ADD CONSTRAINT "BankImportCommand_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "BankImportSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankImportArtifact" ADD CONSTRAINT "BankImportArtifact_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "BankImportSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OverheadProrationPolicy" ADD CONSTRAINT "OverheadProrationPolicy_taxCloseId_fkey" FOREIGN KEY ("taxCloseId") REFERENCES "TaxClose"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxCloseReviewProgress" ADD CONSTRAINT "TaxCloseReviewProgress_closeId_fkey" FOREIGN KEY ("closeId") REFERENCES "TaxClose"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementPeriod" ADD CONSTRAINT "StatementPeriod_closeId_fkey" FOREIGN KEY ("closeId") REFERENCES "TaxClose"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementLine" ADD CONSTRAINT "StatementLine_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "StatementPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimingItem" ADD CONSTRAINT "TimingItem_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "StatementPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AllocationSet" ADD CONSTRAINT "AllocationSet_closeId_fkey" FOREIGN KEY ("closeId") REFERENCES "TaxClose"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AllocationSet" ADD CONSTRAINT "AllocationSet_supersededById_fkey" FOREIGN KEY ("supersededById") REFERENCES "AllocationSet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AllocationLine" ADD CONSTRAINT "AllocationLine_setId_fkey" FOREIGN KEY ("setId") REFERENCES "AllocationSet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MovementMatch" ADD CONSTRAINT "MovementMatch_closeId_fkey" FOREIGN KEY ("closeId") REFERENCES "TaxClose"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CloseSnapshot" ADD CONSTRAINT "CloseSnapshot_closeId_fkey" FOREIGN KEY ("closeId") REFERENCES "TaxClose"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DebtBalance" ADD CONSTRAINT "DebtBalance_debtId_fkey" FOREIGN KEY ("debtId") REFERENCES "Debt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DebtPaymentRule" ADD CONSTRAINT "DebtPaymentRule_debtId_fkey" FOREIGN KEY ("debtId") REFERENCES "Debt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EscrowEntry" ADD CONSTRAINT "EscrowEntry_debtId_fkey" FOREIGN KEY ("debtId") REFERENCES "Debt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EscrowEntry" ADD CONSTRAINT "EscrowEntry_sourceSplitId_fkey" FOREIGN KEY ("sourceSplitId") REFERENCES "TransactionSplit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EscrowBalanceAnchor" ADD CONSTRAINT "EscrowBalanceAnchor_debtId_fkey" FOREIGN KEY ("debtId") REFERENCES "Debt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FixedAssetSource" ADD CONSTRAINT "FixedAssetSource_fixedAssetId_fkey" FOREIGN KEY ("fixedAssetId") REFERENCES "FixedAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepreciationEntry" ADD CONSTRAINT "DepreciationEntry_fixedAssetId_fkey" FOREIGN KEY ("fixedAssetId") REFERENCES "FixedAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialStatementSnapshot" ADD CONSTRAINT "FinancialStatementSnapshot_setId_fkey" FOREIGN KEY ("setId") REFERENCES "FinancialStatementSet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

