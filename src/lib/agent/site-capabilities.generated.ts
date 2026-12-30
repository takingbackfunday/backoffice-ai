// AUTO-GENERATED — do not edit by hand. Run: pnpm run build:capabilities
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const _data: any[] = [
  {
    "route": "/accounts/new",
    "title": "Add account",
    "purpose": "Manually add a new bank or financial account — set type, currency, country, and opening balance.",
    "jobsToBeDone": [
      "Add a checking, savings, business, or credit card account manually",
      "Set the account currency and country",
      "Set an opening balance"
    ],
    "deepLinks": {},
    "reads": [],
    "writes": [
      "Account",
      "Institution"
    ],
    "relatedRoutes": [
      "/accounts",
      "/bank-accounts"
    ]
  },
  {
    "route": "/accounts",
    "title": "Accounts",
    "purpose": "Manage bank and financial accounts — view balances, types, and transaction counts.",
    "jobsToBeDone": [
      "See all accounts with current balances and transaction counts",
      "Add a new manual account",
      "View what currency each account uses"
    ],
    "deepLinks": {},
    "reads": [
      "Account",
      "Transaction"
    ],
    "writes": [
      "Account"
    ],
    "relatedRoutes": [
      "/transactions",
      "/bank-accounts"
    ]
  },
  {
    "route": "/activity",
    "title": "Activity",
    "purpose": "See recorded review decisions and proactive monitor findings in one newest-first feed.",
    "jobsToBeDone": [
      "See what was decided in Review",
      "See what proactive monitors surfaced",
      "Jump back into a review from a receipt"
    ],
    "deepLinks": {},
    "reads": [
      "ReviewReceipt",
      "MonitorFinding",
      "ProactiveMonitor"
    ],
    "writes": [],
    "relatedRoutes": [
      "/review",
      "/review/[id]"
    ]
  },
  {
    "route": "/bank-accounts",
    "title": "Bank accounts",
    "purpose": "View and manage bank accounts and cards, fetch transactions from supported banks, and manage remembered bank-browser data.",
    "jobsToBeDone": [
      "See all bank accounts and cards",
      "Add a new bank account manually",
      "Fetch the latest transactions from a supported Chase or N26 account",
      "Forget the trusted-device browser profile or learned export route",
      "Rename an account, archive it, restore it, or permanently delete an unused account after reviewing what depends on it",
      "Show archived accounts and view their transactions"
    ],
    "deepLinks": {},
    "reads": [
      "Account",
      "Institution"
    ],
    "writes": [
      "Account"
    ],
    "relatedRoutes": [
      "/accounts/new",
      "/transactions"
    ]
  },
  {
    "route": "/categories",
    "title": "Categories",
    "purpose": "Manage transaction category groups and categories — add, rename, and reorder categories.",
    "jobsToBeDone": [
      "Add a new category or category group",
      "Rename or delete an existing category",
      "Reorder categories within a group",
      "Reset categories to defaults for a specific business type",
      "See how many transactions are tagged to each category"
    ],
    "deepLinks": {},
    "reads": [
      "CategoryGroup",
      "Category",
      "UserPreference"
    ],
    "writes": [
      "CategoryGroup",
      "Category",
      "UserPreference"
    ],
    "relatedRoutes": [
      "/transactions",
      "/rules",
      "/settings"
    ]
  },
  {
    "route": "/dashboard",
    "title": "Dashboard",
    "purpose": "Overview of finances — KPIs, cashflow chart, net worth, and expenses by category.",
    "jobsToBeDone": [
      "See income, expenses, and net balance at a glance",
      "Chart cashflow over a custom date range",
      "Track net worth across all accounts",
      "See top expense categories for a period",
      "Switch the display currency"
    ],
    "deepLinks": {},
    "reads": [
      "Transaction",
      "Account",
      "Category",
      "CategoryGroup",
      "FxRate"
    ],
    "writes": [],
    "relatedRoutes": [
      "/transactions",
      "/pivot",
      "/accounts"
    ]
  },
  {
    "route": "/financial-statements/[setId]",
    "title": "Statement set detail",
    "purpose": "Work one interim statement set: scope and dates, balance anchors and roll-forward ties, classification roles, the debt schedule and fixed assets, then review, freeze and issue the lender package.",
    "jobsToBeDone": [
      "Enter dated balance anchors with evidence and clear roll-forward breaks",
      "Classify unclassified activity with statement roles",
      "Enter the debt schedule, fixed assets and other balance items",
      "Set a debt payment rule and propose principal/interest splits (anchored or owner-entered fixed) for browser review",
      "Review the income statement, balance sheet and equity tie",
      "Trace operating expense categories to contributing amounts and evidence in the live preview or a saved revision",
      "Compare prior YTD and full-year profit and loss and record variance notes",
      "Freeze a draft snapshot and issue the package owner-side"
    ],
    "deepLinks": {},
    "reads": [
      "FinancialStatementSet",
      "FinancialStatementSnapshot",
      "AccountBalanceAnchor",
      "Debt",
      "DebtBalance",
      "DebtPaymentRule",
      "BalanceItem",
      "Transaction",
      "Account",
      "Category",
      "CategoryGroup",
      "Lease",
      "Project",
      "StatementPeriod",
      "SecurityDepositEvent",
      "PeriodLock",
      "Payee",
      "Receipt",
      "Bill",
      "WorkOrder"
    ],
    "writes": [
      "FinancialStatementSet",
      "FinancialStatementSnapshot",
      "AccountBalanceAnchor",
      "Debt",
      "DebtBalance",
      "DebtPaymentRule",
      "DebtSplitBatch",
      "BalanceItem",
      "Category",
      "PeriodLock"
    ],
    "relatedRoutes": [
      "/transactions",
      "/upload",
      "/portfolio",
      "/tax-close"
    ]
  },
  {
    "route": "/financial-statements",
    "title": "Financial statements",
    "purpose": "List interim financial statement sets (lender package) and create a new year-to-date set for one entity.",
    "jobsToBeDone": [
      "Create a year-to-date income statement and balance sheet set for a lender",
      "Find an existing statement set and its issued revision"
    ],
    "deepLinks": {},
    "reads": [
      "FinancialStatementSet",
      "FinancialStatementSnapshot",
      "Account",
      "Project"
    ],
    "writes": [
      "FinancialStatementSet"
    ],
    "relatedRoutes": [
      "/transactions",
      "/bank-accounts",
      "/portfolio"
    ]
  },
  {
    "route": "/fixed-assets",
    "title": "Fixed assets",
    "purpose": "Maintain the per-property fixed-asset register: MACRS classes, placed-in-service basis, recommended schedules, attended promotion of ledger lines, monthly depreciation posting, disposals and legacy conversion.",
    "jobsToBeDone": [
      "Create and edit fixed assets (land, buildings, personal property) with preparer elections",
      "Preview the recommended MACRS schedule and mid-quarter test for an asset",
      "Promote capitalized repair ledger lines into a new asset",
      "Post monthly/annual depreciation and record disposals",
      "Convert legacy balance items into register assets once per property"
    ],
    "deepLinks": {
      "asset-register": "The asset table; select a row for detail, sources, entries and the recommended schedule",
      "post-depreciation": "Post a year of depreciation from the selected asset panel"
    },
    "reads": [
      "FixedAsset",
      "FixedAssetSource",
      "DepreciationEntry",
      "Project",
      "Category"
    ],
    "writes": [
      "FixedAsset",
      "FixedAssetSource",
      "DepreciationEntry",
      "Transaction",
      "TransactionSplit"
    ],
    "relatedRoutes": [
      "/tax",
      "/financial-statements",
      "/mileage"
    ]
  },
  {
    "route": "/mileage",
    "title": "Mileage log",
    "purpose": "Log business trips with substantiation fields and see IRS standard-rate deductions per property and rate period (feeds Schedule E Line 6 in the tax close).",
    "jobsToBeDone": [
      "Log, edit and delete mileage trips with vehicle labels",
      "Filter trips by year and property",
      "See the standard-mileage deduction summary per property and rate period",
      "Export the trip log as CSV"
    ],
    "deepLinks": {
      "trip-summary": "Deduction summary cards and per-(property, rate period) totals above the trip table"
    },
    "reads": [
      "MileageTrip",
      "Project"
    ],
    "writes": [
      "MileageTrip"
    ],
    "relatedRoutes": [
      "/tax",
      "/fixed-assets",
      "/tax-close"
    ]
  },
  {
    "route": "/payees",
    "title": "Payees",
    "purpose": "Manage payees — assign default categories to vendors, merchants, and income sources.",
    "jobsToBeDone": [
      "See all payees with their default categories and transaction counts",
      "Assign or change a payee's default category",
      "Search payees by name",
      "Delete unused payees"
    ],
    "deepLinks": {},
    "reads": [
      "Payee",
      "Category"
    ],
    "writes": [
      "Payee"
    ],
    "relatedRoutes": [
      "/rules",
      "/transactions"
    ]
  },
  {
    "route": "/pivot",
    "title": "Pivot table",
    "purpose": "Flexible pivot table for slicing and aggregating transaction data by any dimension.",
    "jobsToBeDone": [
      "Group transactions by category, account, project, payee, or time period",
      "Compare income and expenses across different dimensions",
      "Toggle subtotals, grand totals, and decimal display",
      "Export pivot data to CSV",
      "Save and load named pivot presets"
    ],
    "deepLinks": {},
    "reads": [
      "Transaction",
      "Category",
      "Account",
      "Payee"
    ],
    "writes": [],
    "relatedRoutes": [
      "/transactions",
      "/dashboard"
    ]
  },
  {
    "route": "/portfolio",
    "title": "Portfolio",
    "purpose": "Property portfolio dashboard showing occupancy rates, rent roll, and maintenance overview.",
    "jobsToBeDone": [
      "See occupancy rates across all properties",
      "View scheduled monthly rent by currency across the portfolio and for each property",
      "Check which leases are expiring soon",
      "See open maintenance requests across all properties",
      "Navigate to a specific property"
    ],
    "deepLinks": {},
    "reads": [
      "Project",
      "Unit",
      "Lease",
      "MaintenanceRequest",
      "Tenant"
    ],
    "writes": [],
    "relatedRoutes": [
      "/projects"
    ]
  },
  {
    "route": "/projects/[slug]/financials",
    "title": "Project financials",
    "purpose": "Financial summary for a single project — transactions, receipts, income vs. expenses, and categorisation.",
    "jobsToBeDone": [
      "See all transactions attributed to this project",
      "View income and expense totals for the project",
      "Categorise or re-categorise project transactions",
      "See receipts linked to project expenses",
      "Filter by date range or category"
    ],
    "deepLinks": {},
    "reads": [
      "Transaction",
      "Receipt",
      "CategoryGroup",
      "Category",
      "Payee"
    ],
    "writes": [
      "Transaction"
    ],
    "relatedRoutes": [
      "/transactions",
      "/receipts",
      "/projects/[slug]"
    ]
  },
  {
    "route": "/projects/[slug]/invoices/[invoiceId]/edit",
    "title": "Edit invoice",
    "purpose": "Modify an existing invoice — line items, tax, dates, currency, notes, and payment instructions.",
    "jobsToBeDone": [
      "Add, remove, or edit line items",
      "Change due date or issue date",
      "Add or change tax (VAT, sales tax)",
      "Change the invoice currency",
      "Update notes or payment terms",
      "Save changes, or save & download the updated PDF"
    ],
    "deepLinks": {},
    "reads": [
      "Invoice",
      "InvoiceLineItem",
      "UserPreference"
    ],
    "writes": [
      "Invoice",
      "InvoiceLineItem"
    ],
    "editorContext": "invoice",
    "relatedRoutes": [
      "/settings#invoice-notes-default",
      "/settings#payment-instructions",
      "/projects/[slug]/invoices/[invoiceId]"
    ]
  },
  {
    "route": "/projects/[slug]/invoices/[invoiceId]",
    "title": "Invoice detail",
    "purpose": "View a single invoice — see line items, payment history, and status. Download the PDF to send via your own email (primary flow), or send by email from the overflow menu.",
    "jobsToBeDone": [
      "Review a sent or paid invoice",
      "See the payment history and outstanding balance",
      "Download the invoice PDF and mark it sent (optional: send by email from the overflow menu)",
      "Track status via the Draft → Sent → Paid stepper",
      "Record a payment or link a bank transaction",
      "Void or renegotiate an invoice",
      "Navigate to the edit page to make changes"
    ],
    "deepLinks": {
      "pipeline-breadcrumb": "Pipeline breadcrumb showing quote → invoice chain",
      "history": "Renegotiation history panel (collapsed)",
      "payments": "Payments section with record payment form"
    },
    "reads": [
      "Invoice",
      "InvoiceLineItem",
      "Payment",
      "UserPreference"
    ],
    "writes": [
      "Invoice"
    ],
    "relatedRoutes": [
      "/projects/[slug]/invoices/[invoiceId]/edit",
      "/projects/[slug]/invoices",
      "/settings#payment-instructions"
    ]
  },
  {
    "route": "/projects/[slug]/invoices/new",
    "title": "New invoice",
    "purpose": "Create a new invoice for a client or property project — add line items, set tax, dates, currency, and payment instructions.",
    "jobsToBeDone": [
      "Add line items to a new invoice",
      "Set issue date and due date",
      "Apply tax (VAT, sales tax, etc.)",
      "Set the invoice currency",
      "Add notes and payment instructions",
      "Save a draft, or create & download the PDF to send via your own email",
      "Link the invoice to a specific job",
      "Convert expense transactions into line items with “From transactions” (tagging transactions to this project on Add)"
    ],
    "deepLinks": {},
    "reads": [
      "Project",
      "ClientProfile",
      "Job",
      "PropertyProfile",
      "Unit",
      "Lease",
      "Tenant",
      "UserPreference",
      "Transaction",
      "TransactionSplit",
      "Account"
    ],
    "writes": [
      "Invoice",
      "InvoiceLineItem",
      "Transaction"
    ],
    "editorContext": "invoice",
    "relatedRoutes": [
      "/settings#invoice-notes-default",
      "/settings#payment-instructions",
      "/projects/[slug]/invoices"
    ]
  },
  {
    "route": "/projects/[slug]/invoices",
    "title": "Invoices",
    "purpose": "List all invoices for a project — filter by status, see totals, create new invoices.",
    "jobsToBeDone": [
      "See all invoices for a client or property project",
      "Filter invoices by status (draft, sent, paid, overdue, void)",
      "See invoice totals, balances, and AR aging",
      "Create a new invoice for this project",
      "Download an invoice PDF inline (marks it pending-sent for drafts)",
      "Navigate to an invoice detail page"
    ],
    "deepLinks": {},
    "reads": [
      "Invoice",
      "InvoiceLineItem",
      "Payment",
      "Job",
      "UserPreference"
    ],
    "writes": [
      "Invoice"
    ],
    "relatedRoutes": [
      "/projects/[slug]/invoices/new",
      "/settings#invoice-notes-default",
      "/settings#payment-instructions"
    ]
  },
  {
    "route": "/projects/[slug]/jobs/[jobId]",
    "title": "Job detail",
    "purpose": "View job invoices, payments, quotes and time, and manage subcontractor work orders.",
    "jobsToBeDone": [
      "See all invoices and quotes linked to a specific job",
      "See invoiced sales excluding tax, payments recorded and outstanding including tax by currency",
      "Create a new work order for a subcontractor on this job",
      "Add a bill against an existing work order",
      "Change the job status (active, on hold, completed)",
      "Check approved and paid work-order bills"
    ],
    "deepLinks": {},
    "reads": [
      "Job",
      "Invoice",
      "InvoiceLineItem",
      "InvoicePayment",
      "Quote",
      "WorkOrder",
      "Bill",
      "Vendor"
    ],
    "writes": [
      "Job",
      "WorkOrder",
      "Bill"
    ],
    "relatedRoutes": [
      "/projects/[slug]/jobs",
      "/projects/[slug]/invoices/new",
      "/projects/[slug]/work-orders",
      "/vendors"
    ]
  },
  {
    "route": "/projects/[slug]/jobs",
    "title": "Jobs",
    "purpose": "List all jobs for a client project — see status, billing type, and navigate to job details.",
    "jobsToBeDone": [
      "See all jobs for this client and their status (draft, active, on hold, completed)",
      "Create a new job",
      "Navigate to a job to see its invoices, quotes, and work orders",
      "See billing type for each job (fixed price, time and materials, retainer)"
    ],
    "deepLinks": {},
    "reads": [
      "Job",
      "ClientProfile"
    ],
    "writes": [
      "Job"
    ],
    "relatedRoutes": [
      "/projects/[slug]/jobs/[jobId]",
      "/projects/[slug]/invoices",
      "/projects/[slug]/work-orders"
    ]
  },
  {
    "route": "/projects/[slug]/leases",
    "title": "Leases",
    "purpose": "List all leases for a property — see start/end dates, rent amounts, status, and tenant details.",
    "jobsToBeDone": [
      "See all active, expired, and expiring-soon leases",
      "Check which leases are month-to-month",
      "View rent amount and lease term per lease",
      "Navigate to a unit or tenant from a lease record"
    ],
    "deepLinks": {},
    "reads": [
      "Lease",
      "Tenant",
      "Unit"
    ],
    "writes": [
      "Lease"
    ],
    "relatedRoutes": [
      "/projects/[slug]/units",
      "/projects/[slug]/tenants"
    ]
  },
  {
    "route": "/projects/[slug]/listings",
    "title": "Listings",
    "purpose": "Manage rental listings for vacant units — create, publish, and track applicant enquiries.",
    "jobsToBeDone": [
      "See all active and draft listings for this property",
      "Create a listing for a vacant unit",
      "Edit listing details (description, rent, photos)",
      "See applicant enquiries for a listing",
      "Publish or unpublish a listing"
    ],
    "deepLinks": {},
    "reads": [
      "Listing",
      "PropertyProfile",
      "Unit"
    ],
    "writes": [
      "Listing"
    ],
    "relatedRoutes": [
      "/projects/[slug]/units",
      "/projects/[slug]/tenants"
    ]
  },
  {
    "route": "/projects/[slug]/maintenance/[requestId]",
    "title": "Maintenance request",
    "purpose": "View and manage a single maintenance request — see description, unit, work order, and bills.",
    "jobsToBeDone": [
      "See the full description and priority of a maintenance issue",
      "Assign a vendor and create a work order for this request",
      "Add a bill once the work is completed",
      "Update the request status (open, in-progress, completed)",
      "See which unit the request is associated with"
    ],
    "deepLinks": {},
    "reads": [
      "MaintenanceRequest",
      "Unit",
      "WorkOrder",
      "Bill",
      "Vendor"
    ],
    "writes": [
      "MaintenanceRequest",
      "WorkOrder",
      "Bill"
    ],
    "relatedRoutes": [
      "/projects/[slug]/maintenance",
      "/projects/[slug]/units/[unitId]",
      "/vendors"
    ]
  },
  {
    "route": "/projects/[slug]/maintenance",
    "title": "Maintenance",
    "purpose": "Board view of all maintenance requests for a property — track open, in-progress, and completed requests.",
    "jobsToBeDone": [
      "See all open and in-progress maintenance requests",
      "Check which requests have a work order assigned",
      "Create a new maintenance request",
      "Filter requests by unit or priority",
      "Navigate to a request to see details and assign a vendor"
    ],
    "deepLinks": {},
    "reads": [
      "MaintenanceRequest",
      "Unit",
      "WorkOrder"
    ],
    "writes": [
      "MaintenanceRequest"
    ],
    "relatedRoutes": [
      "/projects/[slug]/maintenance/[requestId]",
      "/projects/[slug]/units",
      "/vendors"
    ]
  },
  {
    "route": "/projects/[slug]/messages/[tenantId]",
    "title": "Tenant conversation",
    "purpose": "Full message thread with a single tenant — send and receive messages.",
    "jobsToBeDone": [
      "Read the full conversation history with a tenant",
      "Send a new message to this tenant",
      "See the tenant's unit and lease context alongside the conversation"
    ],
    "deepLinks": {},
    "reads": [
      "Tenant",
      "Message",
      "Lease",
      "Unit"
    ],
    "writes": [
      "Message"
    ],
    "relatedRoutes": [
      "/projects/[slug]/messages",
      "/projects/[slug]/tenants/[tenantId]"
    ]
  },
  {
    "route": "/projects/[slug]/messages",
    "title": "Messages",
    "purpose": "Inbox of all tenant message threads for a property — see latest messages and navigate to individual conversations.",
    "jobsToBeDone": [
      "See all tenant conversations in one place",
      "Identify which tenants have unread messages",
      "Start a new message thread with a tenant",
      "Navigate to a specific tenant conversation"
    ],
    "deepLinks": {},
    "reads": [
      "Tenant",
      "Message"
    ],
    "writes": [
      "Message"
    ],
    "relatedRoutes": [
      "/projects/[slug]/messages/[tenantId]",
      "/projects/[slug]/tenants"
    ]
  },
  {
    "route": "/projects/[slug]",
    "title": "Project overview",
    "purpose": "Overview page for a single project — CLIENT shows active jobs and client info; PROPERTY shows unit occupancy and rent status.",
    "jobsToBeDone": [
      "See a summary of active jobs and outstanding invoices for a client project",
      "See unit occupancy, rent status, and upcoming lease renewals for a property",
      "Edit client contact details (name, email, phone, company)",
      "Navigate to invoices, quotes, jobs, or work orders for a client project",
      "Navigate to units, leases, tenants, maintenance, or financials for a property"
    ],
    "deepLinks": {},
    "reads": [
      "Project",
      "ClientProfile",
      "Job",
      "PropertyProfile",
      "Unit",
      "Lease",
      "Tenant",
      "Invoice",
      "InvoiceLineItem",
      "Payment"
    ],
    "writes": [
      "ClientProfile"
    ],
    "relatedRoutes": [
      "/projects/[slug]/invoices",
      "/projects/[slug]/jobs",
      "/projects/[slug]/units",
      "/projects/[slug]/financials"
    ]
  },
  {
    "route": "/projects/[slug]/quotes/[quoteId]/amend",
    "title": "Quote amendment",
    "purpose": "Create a change order (amendment) to an accepted quote — add or modify line items with adjusted pricing.",
    "jobsToBeDone": [
      "Add change order line items with descriptions, quantities, and prices",
      "Review the amendment total before submitting",
      "Create the amendment and navigate to its detail page"
    ],
    "deepLinks": {},
    "reads": [
      "Quote",
      "QuoteSection",
      "QuoteLineItem"
    ],
    "writes": [
      "Quote",
      "QuoteSection",
      "QuoteLineItem"
    ],
    "relatedRoutes": [
      "/projects/[slug]/quotes/[quoteId]",
      "/projects/[slug]/quotes"
    ]
  },
  {
    "route": "/projects/[slug]/quotes/[quoteId]/edit",
    "title": "Quote editor",
    "purpose": "Edit a draft quote — modify sections, line items, pricing, terms, costs, and tags.",
    "jobsToBeDone": [
      "Edit quote title, currency, and validity period",
      "Add, remove, or reorder sections and line items",
      "Set item prices, quantities, units, and cost rates",
      "Apply margin rules and tag items for auto-pricing",
      "Review a blended margin percentage",
      "Save draft or save and download the quote PDF"
    ],
    "deepLinks": {},
    "reads": [
      "Quote",
      "QuoteSection",
      "QuoteLineItem",
      "MarginRule"
    ],
    "writes": [
      "Quote",
      "QuoteSection",
      "QuoteLineItem"
    ],
    "editorContext": "quote",
    "relatedRoutes": [
      "/projects/[slug]/quotes/[quoteId]",
      "/projects/[slug]/quotes"
    ]
  },
  {
    "route": "/projects/[slug]/quotes/[quoteId]",
    "title": "Quote detail",
    "purpose": "View a client quote — see sections, line items, pricing, status, and manage signatures or amendments.",
    "jobsToBeDone": [
      "Review quote sections, items, and total pricing",
      "Download the quote PDF and mark it sent (optional: send by email)",
      "Mark a quote as accepted or rejected",
      "Create an amendment to a signed quote",
      "Convert an accepted quote to an invoice",
      "See previous and next versions of this quote"
    ],
    "deepLinks": {
      "pipeline-breadcrumb": "Pipeline breadcrumb showing quote → invoices chain",
      "fulfillment": "Fulfillment bar for accepted quotes (invoicing progress)",
      "amendments": "Amendments list for this quote"
    },
    "reads": [
      "Quote",
      "QuoteSection",
      "QuoteItem",
      "Job",
      "ClientProfile"
    ],
    "writes": [
      "Quote"
    ],
    "relatedRoutes": [
      "/projects/[slug]/quotes",
      "/projects/[slug]/invoices/new"
    ]
  },
  {
    "route": "/projects/[slug]/quotes/new",
    "title": "New quote",
    "purpose": "Create a new client-facing quote for a client project.",
    "jobsToBeDone": [
      "Start a new quote for a client project",
      "Link the quote to an active job",
      "Set the quote title and initial details"
    ],
    "deepLinks": {},
    "reads": [
      "Job",
      "ClientProfile"
    ],
    "writes": [
      "Quote"
    ],
    "relatedRoutes": [
      "/projects/[slug]/quotes"
    ]
  },
  {
    "route": "/projects/[slug]/quotes",
    "title": "Quotes",
    "purpose": "List all client-facing quotes for a project — see status, totals, and create new quotes.",
    "jobsToBeDone": [
      "See all quotes and their status (draft, sent, accepted, rejected, superseded)",
      "Check which quotes have been signed or accepted",
      "Create a new quote",
      "Download quote PDFs to send via your own email",
      "Navigate to a quote to view, edit, download, or track it"
    ],
    "deepLinks": {},
    "reads": [
      "Quote",
      "Job",
      "ClientProfile"
    ],
    "writes": [
      "Quote"
    ],
    "relatedRoutes": [
      "/projects/[slug]/quotes/new",
      "/settings"
    ]
  },
  {
    "route": "/projects/[slug]/tenants/[tenantId]",
    "title": "Tenant detail",
    "purpose": "View a single tenant — contact info, lease history, rent invoice status, and maintenance requests.",
    "jobsToBeDone": [
      "See tenant contact details (name, email, phone)",
      "View the tenant's current and past leases",
      "Check outstanding and paid rent invoices for this tenant",
      "See open maintenance requests submitted by this tenant",
      "Send a message to this tenant",
      "Edit tenant contact information"
    ],
    "deepLinks": {},
    "reads": [
      "Tenant",
      "Lease",
      "Unit",
      "Invoice",
      "InvoiceLineItem",
      "Payment",
      "MaintenanceRequest"
    ],
    "writes": [
      "Tenant",
      "Lease"
    ],
    "relatedRoutes": [
      "/projects/[slug]/tenants",
      "/projects/[slug]/messages/[tenantId]",
      "/projects/[slug]/units/[unitId]"
    ]
  },
  {
    "route": "/projects/[slug]/tenants",
    "title": "Tenants",
    "purpose": "List all tenants for a property — see contact info, unit assignment, and lease status.",
    "jobsToBeDone": [
      "See all tenants and the unit each is assigned to",
      "Check which tenants have active, expiring, or ended leases",
      "Navigate to a tenant detail page",
      "Send a message to a tenant"
    ],
    "deepLinks": {
      "applicant-pipeline": "Applicant pipeline stepper (status + next action)",
      "applicant-docs": "Applicant documents section"
    },
    "reads": [
      "Tenant",
      "Lease",
      "Unit"
    ],
    "writes": [
      "Tenant"
    ],
    "relatedRoutes": [
      "/projects/[slug]/tenants/[tenantId]",
      "/projects/[slug]/messages",
      "/projects/[slug]/units"
    ]
  },
  {
    "route": "/projects/[slug]/time",
    "title": "Time tracking",
    "purpose": "Track billable hours for a client project — log time entries against jobs and see totals.",
    "jobsToBeDone": [
      "Log a new time entry for a job on this project",
      "See total hours logged per job",
      "Edit or delete a time entry",
      "View billable hours ready to invoice"
    ],
    "deepLinks": {},
    "reads": [
      "TimeEntry",
      "Job"
    ],
    "writes": [
      "TimeEntry"
    ],
    "relatedRoutes": [
      "/projects/[slug]/jobs",
      "/projects/[slug]/invoices/new"
    ]
  },
  {
    "route": "/projects/[slug]/units/[unitId]",
    "title": "Unit detail",
    "purpose": "View and manage a single rental unit — lease history, tenant info, rent invoices, maintenance requests, and unit details.",
    "jobsToBeDone": [
      "See the current lease and tenant for this unit",
      "View outstanding and paid rent invoices for this unit",
      "Check open maintenance requests for this unit",
      "Edit unit details (label, bedrooms, rent amount)",
      "Create a new lease for a vacant unit",
      "End a lease or mark it as month-to-month"
    ],
    "deepLinks": {},
    "reads": [
      "Unit",
      "Lease",
      "Tenant",
      "Invoice",
      "InvoiceLineItem",
      "Payment",
      "MaintenanceRequest"
    ],
    "writes": [
      "Unit",
      "Lease"
    ],
    "relatedRoutes": [
      "/projects/[slug]/units",
      "/projects/[slug]/tenants/[tenantId]",
      "/projects/[slug]/maintenance"
    ]
  },
  {
    "route": "/projects/[slug]/units",
    "title": "Units",
    "purpose": "Board view of all rental units in a property — see occupancy, current tenant, rent amount, and lease status.",
    "jobsToBeDone": [
      "See which units are occupied, vacant, or expiring soon",
      "See the current tenant and rent amount per unit",
      "Add a new unit to the property",
      "Navigate to a unit to manage its lease or tenant"
    ],
    "deepLinks": {},
    "reads": [
      "Unit",
      "Lease",
      "Tenant",
      "PropertyProfile"
    ],
    "writes": [
      "Unit"
    ],
    "relatedRoutes": [
      "/projects/[slug]/units/[unitId]",
      "/projects/[slug]/leases",
      "/projects/[slug]/tenants"
    ]
  },
  {
    "route": "/projects/[slug]/work-orders",
    "title": "Work orders",
    "purpose": "List all work orders for a client project — see vendor assignments, agreed costs, bill status, and manage subcontractor work.",
    "jobsToBeDone": [
      "See all work orders for this project and their status",
      "Check which work orders have been billed and which are outstanding",
      "Create a new work order for a subcontractor",
      "Assign or change the vendor on a work order",
      "Add a bill against a completed work order",
      "See the agreed cost and actual billed amount per work order"
    ],
    "deepLinks": {},
    "reads": [
      "WorkOrder",
      "Vendor",
      "Job",
      "Bill"
    ],
    "writes": [
      "WorkOrder",
      "Bill"
    ],
    "relatedRoutes": [
      "/projects/[slug]/jobs/[jobId]",
      "/vendors",
      "/transactions"
    ]
  },
  {
    "route": "/projects/new",
    "title": "New project",
    "purpose": "Create a new project — choose type (client, property, or other), name it, and set it up.",
    "jobsToBeDone": [
      "Create a new client project for a freelance client",
      "Create a new property project for a rental property",
      "Create a general other project for tracking miscellaneous expenses",
      "Set the project name and description"
    ],
    "deepLinks": {},
    "reads": [],
    "writes": [
      "Project",
      "ClientProfile",
      "PropertyProfile"
    ],
    "relatedRoutes": [
      "/projects",
      "/projects/[slug]"
    ]
  },
  {
    "route": "/projects",
    "title": "Projects",
    "purpose": "List all projects — CLIENT (freelance), PROPERTY, and OTHER — with creation shortcuts.",
    "jobsToBeDone": [
      "See all projects and their type (client, property, other)",
      "Create a new client, property, or other project",
      "Create a new work order or intake a subcontractor bill",
      "Navigate to a specific project's detail page"
    ],
    "deepLinks": {},
    "reads": [
      "Project",
      "ClientProfile",
      "Unit"
    ],
    "writes": [
      "Project",
      "WorkOrder",
      "Bill"
    ],
    "relatedRoutes": [
      "/studio",
      "/portfolio"
    ]
  },
  {
    "route": "/receipts",
    "title": "Receipts",
    "purpose": "Upload and OCR receipts — automatically extracts vendor, amount, date, and tax.",
    "jobsToBeDone": [
      "Upload a receipt image or PDF for OCR processing",
      "View extracted receipt data (vendor, amount, date, tax)",
      "Link a receipt to a matching bank transaction",
      "Retry failed OCR processing",
      "Delete or edit receipt records"
    ],
    "deepLinks": {},
    "reads": [
      "Receipt",
      "Transaction"
    ],
    "writes": [
      "Receipt"
    ],
    "relatedRoutes": [
      "/transactions"
    ]
  },
  {
    "route": "/review/[id]",
    "title": "Review bank entries",
    "purpose": "Compare imported evidence, preview owner decisions, check receipts and finish or defer open items.",
    "jobsToBeDone": [
      "Check observed dates and gaps",
      "Confirm an assignment or a category group",
      "Compare a rent credit with a refundable deposit",
      "Correct a receipt"
    ],
    "deepLinks": {
      "receipts": "#receipts",
      "coverage": "#coverage"
    },
    "reads": [
      "FinancialReview",
      "Transaction",
      "TransactionSplit",
      "Account",
      "Invoice",
      "Lease",
      "ReviewReceipt"
    ],
    "writes": [
      "FinancialReview",
      "ReviewItemState",
      "ReviewReceipt",
      "InvoicePayment",
      "SecurityDepositEvent",
      "Transaction"
    ],
    "relatedRoutes": [
      "/review",
      "/transactions",
      "/upload"
    ]
  },
  {
    "route": "/review",
    "title": "Review",
    "purpose": "Select the bank accounts and dates for a financial review or resume a saved review.",
    "jobsToBeDone": [
      "Choose a period and accounts",
      "Resume a review on another device"
    ],
    "deepLinks": {
      "start": "?start=1"
    },
    "reads": [
      "Account",
      "FinancialReview"
    ],
    "writes": [
      "FinancialReview"
    ],
    "relatedRoutes": [
      "/upload",
      "/review/[id]"
    ]
  },
  {
    "route": "/rules",
    "title": "Categorisation rules",
    "purpose": "Create and manage rules that auto-categorise transactions on import.",
    "jobsToBeDone": [
      "Create, edit, delete, or reorder categorisation rules",
      "View and accept AI-suggested rules",
      "Run the AI rules agent to generate new suggestions",
      "See which categories and payees rules assign"
    ],
    "deepLinks": {},
    "reads": [
      "CategorizationRule",
      "RuleSuggestion",
      "Transaction",
      "Category",
      "Payee"
    ],
    "writes": [
      "CategorizationRule",
      "RuleSuggestion"
    ],
    "relatedRoutes": [
      "/transactions"
    ]
  },
  {
    "route": "/settings",
    "title": "Settings",
    "purpose": "Manage user preferences, business info, payment methods, invoice templates, invoice defaults, and proactive monitors with a live preview.",
    "jobsToBeDone": [
      "Change business name, address, email, phone, VAT number, or website",
      "Add or edit payment methods (bank transfer, PayPal, Stripe, custom)",
      "Set default text for invoice notes and payment instructions",
      "Choose an invoice template (logo placement) and toggle the text business name",
      "Configure margin rules used in quote generation",
      "Create, pause, snooze, or dismiss proactive rent checks, saved questions, and review reminders"
    ],
    "deepLinks": {
      "business-name": "#business-name",
      "business-address": "#business-address",
      "invoice-template": "#invoice-template",
      "invoice-notes-default": "#invoice-notes-default",
      "payment-instructions": "#payment-instructions",
      "payment-methods": "#payment-methods",
      "margin-rules": "#margin-rules",
      "proactive-monitors": "#monitors"
    },
    "reads": [
      "UserPreference",
      "MarginRule",
      "ProactiveMonitor",
      "MonitorFinding"
    ],
    "writes": [
      "UserPreference",
      "MarginRule",
      "ProactiveMonitor",
      "MonitorFinding"
    ],
    "relatedRoutes": [
      "/projects/[slug]/invoices/new"
    ]
  },
  {
    "route": "/setup/work-profile",
    "title": "Set up work profile",
    "purpose": "First-time setup where users describe their work in plain English so AI generates quote templates and a service-item library.",
    "jobsToBeDone": [
      "Describe your profession and services in a few sentences",
      "Generate quote templates and a reusable service-item library from the description",
      "Review generated templates and items before saving",
      "Skip setup and do it later from Settings"
    ],
    "reads": [
      "UserPreference"
    ],
    "writes": [
      "QuoteTemplate",
      "ServiceItem"
    ],
    "deepLinks": {}
  },
  {
    "route": "/studio",
    "title": "Client Hub",
    "purpose": "Overview of all freelance clients — outstanding invoices, overdue amounts, and quick invoice/work-order actions.",
    "jobsToBeDone": [
      "See which clients owe money (overdue and outstanding balances)",
      "Create a new invoice for a client",
      "Mark unsent draft invoices as sent",
      "Create a new work order or intake a subcontractor bill",
      "Filter client cards by payment status (overdue, outstanding, collected)"
    ],
    "deepLinks": {},
    "reads": [
      "Project",
      "Invoice",
      "Quote",
      "ClientProfile",
      "Job"
    ],
    "writes": [
      "Invoice",
      "WorkOrder",
      "Bill"
    ],
    "relatedRoutes": [
      "/projects",
      "/vendors"
    ]
  },
  {
    "route": "/tax",
    "title": "Tax Hub",
    "purpose": "Track overall tax-year progress across intake, tax close, 1099 readiness, and financial statements; browse and download documents per step; manage app-only vendor TINs and period locks.",
    "jobsToBeDone": [
      "See tax-year progress across intake, statement verification, close review, 1099 readiness, and financial statements",
      "Browse and download bank statements, imports, bills, receipts, and vendor W-9s grouped by tax step",
      "Download frozen tax-close workbooks, issued financial statements, and the 1099 CSV",
      "Enter or update a vendor TIN and 1099 tax profile in the app",
      "Check or change the bookkeeping period lock in the app"
    ],
    "deepLinks": {
      "period-lock": "#period-lock",
      "documents": "#tax-documents",
      "vendor-tins": "#vendor-tins"
    },
    "reads": [
      "TaxIntakeProfile",
      "TaxClose",
      "TaxCloseReviewProgress",
      "StatementPeriod",
      "CloseSnapshot",
      "FinancialStatementSet",
      "FinancialStatementSnapshot",
      "Vendor",
      "VendorDocument",
      "Bill",
      "Receipt",
      "ImportBatch",
      "PeriodLock"
    ],
    "writes": [
      "Vendor",
      "PeriodLock",
      "PeriodLockEvent"
    ],
    "relatedRoutes": [
      "/tax-close",
      "/tax-1099",
      "/financial-statements",
      "/vendors",
      "/receipts"
    ]
  },
  {
    "route": "/tax-1099",
    "title": "Tax 1099 Readiness",
    "purpose": "Review 1099-NEC candidates by vendor for a tax year: totals, readiness statuses, and excluded card/network payments.",
    "jobsToBeDone": [
      "Review potentially reportable vendor totals for a tax year",
      "Find vendors missing W-9, TIN, mailing address, or classification",
      "Find unlinked payees at/above the reporting threshold",
      "Download the readiness CSV for the preparer"
    ],
    "deepLinks": {},
    "reads": [
      "Transaction",
      "TransactionSplit",
      "Vendor",
      "Payee",
      "Bill",
      "Category",
      "Account"
    ],
    "writes": [],
    "relatedRoutes": [
      "/tax-close",
      "/vendors",
      "/payees"
    ]
  },
  {
    "route": "/tax-close/[closeId]/batches/[batchId]",
    "title": "Tax-close allocation batch review",
    "purpose": "Review a saved proposal for routine allocations and resolve it in the signed-in app.",
    "jobsToBeDone": [
      "Review treatments, filing owners, signed offsets, and exceptions",
      "Apply, discard, or revert an allocation batch"
    ],
    "deepLinks": {},
    "reads": [
      "TaxClose",
      "AllocationBatch",
      "AllocationSet",
      "Transaction",
      "Account",
      "Category",
      "Project"
    ],
    "writes": [
      "AllocationBatch",
      "AllocationSet",
      "AllocationLine"
    ],
    "relatedRoutes": [
      "/tax-close/[closeId]",
      "/transactions"
    ]
  },
  {
    "route": "/tax-close/[closeId]",
    "title": "Tax close detail",
    "purpose": "Work one tax-year close: reconcile statement periods, split transactions between rent, deposits, and expenses, review the bank-to-tax bridge, and freeze the handoff.",
    "jobsToBeDone": [
      "Reconcile a statement period against the ledger",
      "Split a bank entry among rent, refundable deposits, or expenses",
      "Review candidate tax lines and unresolved amounts",
      "Preview routine allocations and stage a batch for owner review when Close Velocity is enabled",
      "Freeze the close and export the handoff workbook"
    ],
    "deepLinks": {},
    "reads": [
      "TaxClose",
      "StatementPeriod",
      "Transaction",
      "AllocationSet",
      "AllocationBatch",
      "CloseSnapshot",
      "SecurityDepositEvent"
    ],
    "writes": [
      "StatementPeriod",
      "AllocationSet",
      "AllocationBatch",
      "CloseSnapshot",
      "PeriodLock"
    ],
    "relatedRoutes": [
      "/tax-close",
      "/tax-close/[closeId]/batches/[batchId]",
      "/transactions",
      "/portfolio"
    ]
  },
  {
    "route": "/tax-close",
    "title": "Rental tax close",
    "purpose": "List tax-year closes and start a new rental close. Each close tracks reconciliation, splits, and the frozen handoff for one tax year.",
    "jobsToBeDone": [
      "Start a tax-year close for a property or set of accounts",
      "Find the close for a tax year"
    ],
    "deepLinks": {},
    "reads": [
      "TaxClose",
      "Account",
      "Project"
    ],
    "writes": [
      "TaxClose",
      "StatementPeriod"
    ],
    "relatedRoutes": [
      "/portfolio",
      "/transactions",
      "/bank-accounts"
    ]
  },
  {
    "route": "/transactions/[id]",
    "title": "Bank entry",
    "purpose": "Inspect a current bank entry separately from its contribution to a financial statement.",
    "jobsToBeDone": [
      "Check the whole bank amount",
      "Inspect a specific linked bill or work order"
    ],
    "deepLinks": {},
    "reads": [
      "Transaction",
      "Account",
      "Payee",
      "Bill",
      "WorkOrder"
    ],
    "writes": [],
    "relatedRoutes": [
      "/transactions"
    ]
  },
  {
    "route": "/transactions/change-sets/[id]",
    "title": "Ledger change set",
    "purpose": "Review the exact category and project edits in an owner-scoped ledger proposal, then approve it or discard it in Backoffice.",
    "jobsToBeDone": [
      "Compare before and after values for every changed transaction",
      "Approve and apply the entire proposal or discard it",
      "Check proposal status and view the receipt"
    ],
    "deepLinks": {},
    "reads": [
      "LedgerChangeSet",
      "Transaction",
      "Category",
      "Project"
    ],
    "writes": [
      "LedgerChangeSet",
      "Transaction"
    ],
    "relatedRoutes": [
      "/transactions"
    ]
  },
  {
    "route": "/transactions/debt-split-batches/[id]",
    "title": "Debt payment split review",
    "purpose": "Review the exact principal/interest split lines proposed for debt payments, then approve and apply them together or discard the proposal in Backoffice.",
    "jobsToBeDone": [
      "Compare proposed principal and interest lines for every matched payment",
      "Approve and apply the entire proposal or discard it",
      "Check proposal status and view the receipt"
    ],
    "deepLinks": {},
    "reads": [
      "DebtSplitBatch",
      "Transaction",
      "TransactionSplit",
      "Debt",
      "DebtPaymentRule"
    ],
    "writes": [
      "DebtSplitBatch",
      "Transaction",
      "TransactionSplit"
    ],
    "relatedRoutes": [
      "/transactions",
      "/financial-statements"
    ]
  },
  {
    "route": "/transactions",
    "title": "Transactions",
    "purpose": "Browse, search, edit, categorise, and bulk-delete bank transactions.",
    "jobsToBeDone": [
      "Search transactions by description, payee, category, or date",
      "Edit a transaction's category, payee, project, or notes",
      "Split a transaction into ledger lines with their own amounts, categories and projects",
      "Bulk delete duplicate or unwanted transactions",
      "Create a categorisation rule from an edited row",
      "Preview competing rules and confirm future Payee assignments for multiple bank descriptions",
      "Filter by account ID (including archived accounts) or project",
      "Record a new transaction in an active account"
    ],
    "deepLinks": {},
    "reads": [
      "Transaction",
      "TransactionSplit",
      "Category",
      "Payee",
      "Project",
      "CategorizationRule"
    ],
    "writes": [
      "Transaction",
      "TransactionSplit",
      "CategorizationRule",
      "SavedRuleChangeReceipt"
    ],
    "relatedRoutes": [
      "/upload",
      "/rules",
      "/bank-accounts"
    ]
  },
  {
    "route": "/transactions/property-changes/[id]",
    "title": "Property change",
    "purpose": "Review one exact transaction property move in Backoffice, then approve it or discard it. Approving changes only that transaction project and never runs invoice matching.",
    "jobsToBeDone": [
      "Compare before and after project for the one transaction",
      "Approve and apply the single move or discard it",
      "Check status and view the receipt"
    ],
    "deepLinks": {},
    "reads": [
      "PropertyChangeIntent",
      "Transaction",
      "Project",
      "TaxClose",
      "AllocationSet"
    ],
    "writes": [
      "PropertyChangeIntent",
      "Transaction"
    ],
    "relatedRoutes": [
      "/transactions"
    ]
  },
  {
    "route": "/upload",
    "title": "Import transactions",
    "purpose": "Import bank transactions from files or fetch a Chase/N26 CSV through the attended bank-browser assistant, then review and map it before import.",
    "jobsToBeDone": [
      "Choose an active account and import transactions from a CSV file",
      "Fetch a CSV from a supported bank after signing in and confirming the date range",
      "Drop a PDF bank statement to extract and import transactions",
      "Import a CSV or Excel statement with separate money-out and money-in columns",
      "Use AI suggestions to map CSV columns to the right fields",
      "Preview which transactions will be imported and which are duplicates",
      "Review Payee and category suggestions before importing and check whether a bank comparison is available"
    ],
    "deepLinks": {},
    "reads": [
      "Account",
      "InstitutionSchema",
      "CategorizationRule",
      "Payee",
      "Category"
    ],
    "writes": [
      "Transaction",
      "ImportBatch"
    ],
    "relatedRoutes": [
      "/transactions",
      "/rules",
      "/bank-accounts"
    ]
  },
  {
    "route": "/vendors/[vendorId]",
    "title": "Vendor detail",
    "purpose": "View a single vendor — contact info, assigned work orders, bills, linked transactions, and uploaded documents.",
    "jobsToBeDone": [
      "See all work orders assigned to this vendor",
      "View bills and payments for this vendor",
      "See transactions linked to this vendor",
      "Upload or view vendor documents (contracts, insurance, etc.)",
      "Edit vendor contact details",
      "Create a new work order for this vendor"
    ],
    "deepLinks": {},
    "reads": [
      "Vendor",
      "Document",
      "WorkOrder",
      "Bill",
      "Transaction"
    ],
    "writes": [
      "Vendor",
      "Document",
      "WorkOrder"
    ],
    "relatedRoutes": [
      "/vendors",
      "/transactions",
      "/projects/[slug]/work-orders"
    ]
  },
  {
    "route": "/vendors",
    "title": "Vendors",
    "purpose": "Manage subcontractors and vendors — view payment history, documents, and add new vendors.",
    "jobsToBeDone": [
      "See all vendors and subcontractors with their contact and tax info",
      "Add a new vendor or subcontractor",
      "View total paid to a vendor across all work orders",
      "Navigate to a vendor's detail page for documents and payment history"
    ],
    "deepLinks": {},
    "reads": [
      "Vendor",
      "VendorDocument",
      "WorkOrder",
      "Bill"
    ],
    "writes": [
      "Vendor"
    ],
    "relatedRoutes": [
      "/vendors/[vendorId]"
    ]
  }
]
export { _data as SITE_CAPABILITIES }
export const SITE_CAPABILITY_INDEX: Record<string, number[]> = {
  "1099": [
    47,
    48
  ],
  "account": [
    0,
    1,
    3,
    11,
    55,
    57
  ],
  "manually": [
    0,
    3
  ],
  "bank": [
    0,
    1,
    3,
    15,
    40,
    41,
    42,
    44,
    47,
    50,
    52,
    55,
    57
  ],
  "financial": [
    0,
    1,
    6,
    7,
    13,
    42,
    47,
    52
  ],
  "type": [
    0,
    4,
    19,
    38,
    39
  ],
  "currency": [
    0,
    1,
    5,
    12,
    14,
    16,
    18,
    28
  ],
  "country": [
    0
  ],
  "opening": [
    0
  ],
  "balance": [
    0,
    5,
    6,
    7,
    8,
    15
  ],
  "checking": [
    0
  ],
  "savings": [
    0
  ],
  "business": [
    0,
    4,
    9,
    44
  ],
  "credit": [
    0,
    41
  ],
  "card": [
    0,
    48
  ],
  "accounts": [
    0,
    1,
    3,
    5,
    42,
    51,
    55
  ],
  "manage": [
    1,
    3,
    4,
    10,
    18,
    21,
    22,
    29,
    35,
    36,
    37,
    43,
    44,
    47,
    59
  ],
  "view": [
    1,
    3,
    12,
    13,
    15,
    18,
    20,
    22,
    23,
    29,
    31,
    32,
    34,
    35,
    36,
    40,
    43,
    53,
    54,
    56,
    58,
    59
  ],
  "balances": [
    1,
    17,
    46
  ],
  "types": [
    1
  ],
  "transaction": [
    1,
    4,
    10,
    11,
    15,
    40,
    53,
    55,
    56
  ],
  "counts": [
    1,
    10
  ],
  "with": [
    1,
    6,
    8,
    9,
    10,
    16,
    22,
    24,
    25,
    27,
    39,
    41,
    44,
    55,
    57,
    59
  ],
  "current": [
    1,
    32,
    35,
    36,
    52
  ],
  "manual": [
    1
  ],
  "what": [
    1,
    2,
    3
  ],
  "each": [
    1,
    4,
    12,
    19,
    33,
    51
  ],
  "uses": [
    1
  ],
  "activity": [
    2,
    6
  ],
  "recorded": [
    2,
    18
  ],
  "review": [
    2,
    6,
    15,
    27,
    28,
    29,
    41,
    42,
    44,
    45,
    47,
    48,
    49,
    50,
    53,
    54,
    56,
    57
  ],
  "decisions": [
    2,
    41
  ],
  "proactive": [
    2,
    44
  ],
  "monitor": [
    2
  ],
  "findings": [
    2
  ],
  "newest": [
    2
  ],
  "first": [
    2,
    45
  ],
  "feed": [
    2
  ],
  "decided": [
    2
  ],
  "monitors": [
    2,
    44
  ],
  "surfaced": [
    2
  ],
  "jump": [
    2
  ],
  "back": [
    2
  ],
  "into": [
    2,
    8,
    16,
    55
  ],
  "from": [
    2,
    3,
    15,
    16,
    20,
    45,
    52,
    55,
    57
  ],
  "receipt": [
    2,
    40,
    41,
    53,
    54,
    56
  ],
  "cards": [
    3,
    46
  ],
  "fetch": [
    3,
    57
  ],
  "transactions": [
    3,
    4,
    11,
    13,
    16,
    43,
    50,
    52,
    53,
    54,
    55,
    56,
    57,
    58
  ],
  "supported": [
    3,
    57
  ],
  "banks": [
    3
  ],
  "remembered": [
    3
  ],
  "browser": [
    3,
    6,
    57
  ],
  "data": [
    3,
    11,
    40
  ],
  "latest": [
    3,
    25
  ],
  "chase": [
    3,
    57
  ],
  "forget": [
    3
  ],
  "trusted": [
    3
  ],
  "device": [
    3,
    42
  ],
  "profile": [
    3,
    45,
    47
  ],
  "learned": [
    3
  ],
  "export": [
    3,
    9,
    11,
    50
  ],
  "route": [
    3
  ],
  "rename": [
    3,
    4
  ],
  "archive": [
    3
  ],
  "restore": [
    3
  ],
  "permanently": [
    3
  ],
  "delete": [
    3,
    4,
    9,
    10,
    34,
    40,
    43,
    55
  ],
  "unused": [
    3,
    10
  ],
  "after": [
    3,
    53,
    56,
    57
  ],
  "reviewing": [
    3
  ],
  "depends": [
    3
  ],
  "show": [
    3
  ],
  "archived": [
    3,
    55
  ],
  "their": [
    3,
    10,
    19,
    31,
    37,
    39,
    45,
    55,
    59
  ],
  "categories": [
    4,
    5,
    6,
    10,
    43,
    55
  ],
  "category": [
    4,
    5,
    10,
    11,
    13,
    41,
    53,
    55,
    57
  ],
  "groups": [
    4
  ],
  "reorder": [
    4,
    28,
    43
  ],
  "group": [
    4,
    11,
    41
  ],
  "existing": [
    4,
    7,
    14,
    18
  ],
  "within": [
    4
  ],
  "reset": [
    4
  ],
  "defaults": [
    4,
    44
  ],
  "specific": [
    4,
    12,
    16,
    18,
    25,
    39,
    52
  ],
  "many": [
    4
  ],
  "tagged": [
    4
  ],
  "dashboard": [
    5,
    12
  ],
  "overview": [
    5,
    12,
    26,
    46
  ],
  "finances": [
    5
  ],
  "kpis": [
    5
  ],
  "cashflow": [
    5
  ],
  "chart": [
    5
  ],
  "worth": [
    5
  ],
  "expenses": [
    5,
    11,
    13,
    38,
    50
  ],
  "income": [
    5,
    6,
    7,
    10,
    11,
    13
  ],
  "glance": [
    5
  ],
  "over": [
    5
  ],
  "custom": [
    5,
    44
  ],
  "date": [
    5,
    7,
    13,
    14,
    16,
    40,
    55,
    57
  ],
  "range": [
    5,
    13,
    57
  ],
  "track": [
    5,
    15,
    21,
    23,
    31,
    34,
    47
  ],
  "across": [
    5,
    11,
    12,
    47,
    59
  ],
  "expense": [
    5,
    6,
    13,
    16
  ],
  "period": [
    5,
    9,
    11,
    28,
    42,
    47,
    50
  ],
  "switch": [
    5
  ],
  "display": [
    5,
    11
  ],
  "statement": [
    6,
    7,
    47,
    50,
    52,
    57
  ],
  "detail": [
    6,
    15,
    17,
    18,
    27,
    29,
    32,
    33,
    35,
    39,
    50,
    58,
    59
  ],
  "work": [
    6,
    18,
    19,
    22,
    23,
    26,
    37,
    39,
    45,
    46,
    50,
    52,
    58,
    59
  ],
  "interim": [
    6,
    7
  ],
  "scope": [
    6
  ],
  "dates": [
    6,
    14,
    16,
    20,
    41,
    42
  ],
  "anchors": [
    6
  ],
  "roll": [
    6,
    12
  ],
  "forward": [
    6
  ],
  "ties": [
    6
  ],
  "classification": [
    6,
    48
  ],
  "roles": [
    6
  ],
  "debt": [
    6,
    54
  ],
  "schedule": [
    6,
    8,
    9
  ],
  "fixed": [
    6,
    8,
    19
  ],
  "assets": [
    6,
    8
  ],
  "then": [
    6,
    53,
    54,
    56,
    57
  ],
  "freeze": [
    6,
    50
  ],
  "issue": [
    6,
    14,
    16,
    22
  ],
  "lender": [
    6,
    7
  ],
  "package": [
    6,
    7
  ],
  "enter": [
    6,
    47
  ],
  "dated": [
    6
  ],
  "evidence": [
    6,
    41
  ],
  "clear": [
    6
  ],
  "breaks": [
    6
  ],
  "classify": [
    6
  ],
  "unclassified": [
    6
  ],
  "other": [
    6,
    38,
    39
  ],
  "items": [
    6,
    8,
    14,
    15,
    16,
    27,
    28,
    29,
    41,
    45
  ],
  "payment": [
    6,
    14,
    15,
    16,
    44,
    46,
    54,
    59
  ],
  "rule": [
    6,
    55
  ],
  "propose": [
    6
  ],
  "principal": [
    6,
    54
  ],
  "interest": [
    6,
    54
  ],
  "splits": [
    6,
    51
  ],
  "anchored": [
    6
  ],
  "owner": [
    6,
    41,
    50,
    53
  ],
  "entered": [
    6
  ],
  "sheet": [
    6,
    7
  ],
  "equity": [
    6
  ],
  "trace": [
    6
  ],
  "operating": [
    6
  ],
  "contributing": [
    6
  ],
  "amounts": [
    6,
    20,
    46,
    50,
    55
  ],
  "live": [
    6,
    44
  ],
  "preview": [
    6,
    8,
    41,
    44,
    50,
    55,
    57
  ],
  "saved": [
    6,
    42,
    44,
    49
  ],
  "revision": [
    6,
    7
  ],
  "compare": [
    6,
    11,
    41,
    53,
    54,
    56
  ],
  "prior": [
    6
  ],
  "full": [
    6,
    22,
    24
  ],
  "year": [
    6,
    7,
    9,
    47,
    48,
    50,
    51
  ],
  "profit": [
    6
  ],
  "loss": [
    6
  ],
  "record": [
    6,
    8,
    15,
    20,
    55
  ],
  "variance": [
    6
  ],
  "notes": [
    6,
    14,
    16,
    44,
    55
  ],
  "draft": [
    6,
    15,
    16,
    17,
    19,
    21,
    28,
    31,
    46
  ],
  "snapshot": [
    6
  ],
  "side": [
    6
  ],
  "statements": [
    6,
    7,
    47
  ],
  "setid": [
    6
  ],
  "list": [
    7,
    17,
    19,
    20,
    31,
    33,
    37,
    39,
    51
  ],
  "sets": [
    7,
    53
  ],
  "create": [
    7,
    8,
    16,
    17,
    18,
    19,
    21,
    22,
    23,
    27,
    29,
    30,
    31,
    35,
    37,
    38,
    39,
    43,
    44,
    46,
    55,
    58
  ],
  "entity": [
    7
  ],
  "find": [
    7,
    48,
    51
  ],
  "issued": [
    7,
    47
  ],
  "maintain": [
    8
  ],
  "property": [
    8,
    9,
    12,
    16,
    17,
    20,
    21,
    23,
    25,
    26,
    33,
    36,
    38,
    39,
    51,
    56
  ],
  "asset": [
    8
  ],
  "register": [
    8
  ],
  "macrs": [
    8
  ],
  "classes": [
    8
  ],
  "placed": [
    8
  ],
  "service": [
    8,
    45
  ],
  "basis": [
    8
  ],
  "recommended": [
    8
  ],
  "schedules": [
    8
  ],
  "attended": [
    8,
    57
  ],
  "promotion": [
    8
  ],
  "ledger": [
    8,
    50,
    53,
    55
  ],
  "lines": [
    8,
    50,
    54,
    55
  ],
  "monthly": [
    8,
    12
  ],
  "depreciation": [
    8
  ],
  "posting": [
    8
  ],
  "disposals": [
    8
  ],
  "legacy": [
    8
  ],
  "conversion": [
    8
  ],
  "edit": [
    8,
    9,
    14,
    15,
    21,
    26,
    28,
    31,
    32,
    34,
    35,
    40,
    43,
    44,
    55,
    58
  ],
  "land": [
    8
  ],
  "buildings": [
    8
  ],
  "personal": [
    8
  ],
  "preparer": [
    8,
    48
  ],
  "elections": [
    8
  ],
  "quarter": [
    8
  ],
  "test": [
    8
  ],
  "promote": [
    8
  ],
  "capitalized": [
    8
  ],
  "repair": [
    8
  ],
  "post": [
    8
  ],
  "annual": [
    8
  ],
  "convert": [
    8,
    16,
    29
  ],
  "once": [
    8,
    22
  ],
  "mileage": [
    9
  ],
  "trips": [
    9
  ],
  "substantiation": [
    9
  ],
  "fields": [
    9,
    57
  ],
  "standard": [
    9
  ],
  "rate": [
    9
  ],
  "deductions": [
    9
  ],
  "feeds": [
    9
  ],
  "line": [
    9,
    14,
    15,
    16,
    27,
    28,
    29
  ],
  "close": [
    9,
    47,
    49,
    50,
    51
  ],
  "vehicle": [
    9
  ],
  "labels": [
    9
  ],
  "filter": [
    9,
    13,
    17,
    23,
    46,
    55
  ],
  "deduction": [
    9
  ],
  "summary": [
    9,
    13,
    26
  ],
  "trip": [
    9
  ],
  "payees": [
    10,
    43,
    48
  ],
  "assign": [
    10,
    22,
    23,
    37,
    43
  ],
  "default": [
    10,
    44
  ],
  "vendors": [
    10,
    48,
    58,
    59
  ],
  "merchants": [
    10
  ],
  "sources": [
    10
  ],
  "change": [
    10,
    14,
    18,
    27,
    37,
    44,
    47,
    53,
    56
  ],
  "payee": [
    10,
    11,
    55,
    57
  ],
  "search": [
    10,
    55
  ],
  "name": [
    10,
    26,
    32,
    38,
    44
  ],
  "pivot": [
    11
  ],
  "table": [
    11
  ],
  "flexible": [
    11
  ],
  "slicing": [
    11
  ],
  "aggregating": [
    11
  ],
  "dimension": [
    11
  ],
  "project": [
    11,
    13,
    16,
    17,
    19,
    26,
    30,
    31,
    34,
    37,
    38,
    39,
    53,
    55,
    56
  ],
  "time": [
    11,
    18,
    19,
    34,
    45
  ],
  "different": [
    11
  ],
  "dimensions": [
    11
  ],
  "toggle": [
    11,
    44
  ],
  "subtotals": [
    11
  ],
  "grand": [
    11
  ],
  "totals": [
    11,
    13,
    17,
    31,
    34,
    48
  ],
  "decimal": [
    11
  ],
  "save": [
    11,
    14,
    16,
    28
  ],
  "load": [
    11
  ],
  "named": [
    11
  ],
  "presets": [
    11
  ],
  "portfolio": [
    12
  ],
  "showing": [
    12
  ],
  "occupancy": [
    12,
    26,
    36
  ],
  "rates": [
    12,
    28
  ],
  "rent": [
    12,
    20,
    21,
    26,
    32,
    35,
    36,
    41,
    44,
    50
  ],
  "maintenance": [
    12,
    22,
    23,
    26,
    32,
    35
  ],
  "properties": [
    12
  ],
  "scheduled": [
    12
  ],
  "check": [
    12,
    18,
    20,
    23,
    31,
    32,
    33,
    35,
    37,
    41,
    47,
    52,
    53,
    54,
    56,
    57
  ],
  "which": [
    12,
    20,
    22,
    23,
    25,
    31,
    33,
    36,
    37,
    43,
    46,
    57
  ],
  "leases": [
    12,
    20,
    26,
    32,
    33
  ],
  "expiring": [
    12,
    20,
    33,
    36
  ],
  "soon": [
    12,
    20,
    36
  ],
  "open": [
    12,
    22,
    23,
    32,
    35,
    41
  ],
  "requests": [
    12,
    23,
    32,
    35
  ],
  "navigate": [
    12,
    15,
    17,
    19,
    20,
    23,
    25,
    26,
    27,
    31,
    33,
    36,
    39,
    59
  ],
  "financials": [
    13,
    26
  ],
  "single": [
    13,
    15,
    22,
    24,
    26,
    32,
    35,
    56,
    58
  ],
  "receipts": [
    13,
    40,
    41,
    47
  ],
  "categorisation": [
    13,
    43,
    55
  ],
  "attributed": [
    13
  ],
  "this": [
    13,
    16,
    17,
    18,
    19,
    21,
    22,
    24,
    29,
    32,
    34,
    35,
    37,
    58
  ],
  "categorise": [
    13,
    43,
    55
  ],
  "linked": [
    13,
    18,
    52,
    58
  ],
  "projects": [
    13,
    14,
    15,
    16,
    17,
    18,
    19,
    20,
    21,
    22,
    23,
    24,
    25,
    26,
    27,
    28,
    29,
    30,
    31,
    32,
    33,
    34,
    35,
    36,
    37,
    38,
    39,
    55
  ],
  "slug": [
    13,
    14,
    15,
    16,
    17,
    18,
    19,
    20,
    21,
    22,
    23,
    24,
    25,
    26,
    27,
    28,
    29,
    30,
    31,
    32,
    33,
    34,
    35,
    36,
    37
  ],
  "invoice": [
    14,
    15,
    16,
    17,
    29,
    32,
    34,
    44,
    46,
    56
  ],
  "modify": [
    14,
    27,
    28
  ],
  "instructions": [
    14,
    16,
    44
  ],
  "remove": [
    14,
    28
  ],
  "sales": [
    14,
    16,
    18
  ],
  "update": [
    14,
    22,
    47
  ],
  "terms": [
    14,
    28
  ],
  "changes": [
    14,
    15,
    56
  ],
  "download": [
    14,
    15,
    16,
    17,
    28,
    29,
    31,
    47,
    48
  ],
  "updated": [
    14
  ],
  "invoices": [
    14,
    15,
    16,
    17,
    18,
    19,
    26,
    32,
    35,
    46
  ],
  "invoiceid": [
    14,
    15
  ],
  "history": [
    15,
    24,
    32,
    35,
    59
  ],
  "status": [
    15,
    17,
    18,
    19,
    20,
    22,
    26,
    29,
    31,
    32,
    33,
    36,
    37,
    46,
    53,
    54,
    56
  ],
  "send": [
    15,
    16,
    24,
    29,
    31,
    32,
    33
  ],
  "your": [
    15,
    16,
    31,
    45
  ],
  "email": [
    15,
    16,
    26,
    29,
    31,
    32,
    44
  ],
  "primary": [
    15
  ],
  "flow": [
    15
  ],
  "overflow": [
    15
  ],
  "menu": [
    15
  ],
  "sent": [
    15,
    17,
    29,
    31,
    46
  ],
  "paid": [
    15,
    17,
    18,
    32,
    35,
    59
  ],
  "outstanding": [
    15,
    18,
    26,
    32,
    35,
    37,
    46
  ],
  "mark": [
    15,
    29,
    35,
    46
  ],
  "optional": [
    15,
    29
  ],
  "stepper": [
    15
  ],
  "link": [
    15,
    16,
    30,
    40
  ],
  "void": [
    15,
    17
  ],
  "renegotiate": [
    15
  ],
  "page": [
    15,
    17,
    26,
    27,
    33,
    39,
    59
  ],
  "make": [
    15
  ],
  "client": [
    16,
    17,
    19,
    26,
    29,
    30,
    31,
    34,
    37,
    38,
    39,
    46
  ],
  "apply": [
    16,
    28,
    49,
    53,
    54,
    56
  ],
  "tagging": [
    16
  ],
  "overdue": [
    17,
    46
  ],
  "aging": [
    17
  ],
  "inline": [
    17
  ],
  "marks": [
    17
  ],
  "pending": [
    17
  ],
  "drafts": [
    17
  ],
  "payments": [
    18,
    48,
    54,
    58
  ],
  "quotes": [
    18,
    19,
    26,
    27,
    28,
    29,
    30,
    31
  ],
  "subcontractor": [
    18,
    37,
    39,
    46,
    59
  ],
  "orders": [
    18,
    19,
    26,
    37,
    58,
    59
  ],
  "invoiced": [
    18
  ],
  "excluding": [
    18
  ],
  "including": [
    18,
    55
  ],
  "order": [
    18,
    22,
    23,
    27,
    37,
    39,
    46,
    52,
    58
  ],
  "bill": [
    18,
    22,
    37,
    39,
    46,
    52
  ],
  "against": [
    18,
    34,
    37,
    50
  ],
  "active": [
    18,
    19,
    20,
    21,
    26,
    30,
    33,
    55,
    57
  ],
  "hold": [
    18,
    19
  ],
  "completed": [
    18,
    19,
    22,
    23,
    37
  ],
  "approved": [
    18
  ],
  "bills": [
    18,
    22,
    47,
    58
  ],
  "jobs": [
    18,
    19,
    26,
    34
  ],
  "jobid": [
    18
  ],
  "billing": [
    19
  ],
  "details": [
    19,
    20,
    21,
    23,
    26,
    30,
    32,
    35,
    58
  ],
  "price": [
    19
  ],
  "materials": [
    19
  ],
  "retainer": [
    19
  ],
  "start": [
    20,
    25,
    30,
    51
  ],
  "tenant": [
    20,
    24,
    25,
    32,
    33,
    35,
    36
  ],
  "expired": [
    20
  ],
  "month": [
    20,
    35
  ],
  "amount": [
    20,
    35,
    36,
    37,
    40,
    52
  ],
  "lease": [
    20,
    24,
    26,
    32,
    33,
    35,
    36
  ],
  "term": [
    20
  ],
  "unit": [
    20,
    21,
    22,
    23,
    24,
    26,
    33,
    35,
    36
  ],
  "listings": [
    21
  ],
  "rental": [
    21,
    35,
    36,
    38,
    51
  ],
  "vacant": [
    21,
    35,
    36
  ],
  "units": [
    21,
    26,
    28,
    35,
    36
  ],
  "publish": [
    21
  ],
  "applicant": [
    21
  ],
  "enquiries": [
    21
  ],
  "listing": [
    21
  ],
  "description": [
    21,
    22,
    38,
    45,
    55
  ],
  "photos": [
    21
  ],
  "unpublish": [
    21
  ],
  "request": [
    22,
    23
  ],
  "priority": [
    22,
    23
  ],
  "vendor": [
    22,
    23,
    37,
    40,
    47,
    48,
    58,
    59
  ],
  "progress": [
    22,
    23,
    47
  ],
  "associated": [
    22
  ],
  "requestid": [
    22
  ],
  "board": [
    23,
    36
  ],
  "have": [
    23,
    25,
    31,
    33,
    37
  ],
  "assigned": [
    23,
    33,
    58
  ],
  "conversation": [
    24,
    25
  ],
  "message": [
    24,
    25,
    32,
    33
  ],
  "thread": [
    24,
    25
  ],
  "receive": [
    24
  ],
  "messages": [
    24,
    25
  ],
  "read": [
    24
  ],
  "context": [
    24
  ],
  "alongside": [
    24
  ],
  "tenantid": [
    24,
    32
  ],
  "inbox": [
    25
  ],
  "threads": [
    25
  ],
  "individual": [
    25
  ],
  "conversations": [
    25
  ],
  "place": [
    25
  ],
  "identify": [
    25
  ],
  "tenants": [
    25,
    26,
    32,
    33
  ],
  "unread": [
    25
  ],
  "shows": [
    26
  ],
  "info": [
    26,
    32,
    33,
    35,
    44,
    58,
    59
  ],
  "upcoming": [
    26
  ],
  "renewals": [
    26
  ],
  "contact": [
    26,
    32,
    33,
    58,
    59
  ],
  "phone": [
    26,
    32,
    44
  ],
  "company": [
    26
  ],
  "quote": [
    27,
    28,
    29,
    30,
    31,
    44,
    45
  ],
  "amendment": [
    27,
    29
  ],
  "accepted": [
    27,
    29,
    31
  ],
  "adjusted": [
    27
  ],
  "pricing": [
    27,
    28,
    29
  ],
  "descriptions": [
    27,
    55
  ],
  "quantities": [
    27,
    28
  ],
  "prices": [
    27,
    28
  ],
  "total": [
    27,
    29,
    34,
    59
  ],
  "before": [
    27,
    45,
    53,
    56,
    57
  ],
  "submitting": [
    27
  ],
  "quoteid": [
    27,
    28,
    29
  ],
  "amend": [
    27
  ],
  "editor": [
    28
  ],
  "sections": [
    28,
    29
  ],
  "costs": [
    28,
    37
  ],
  "tags": [
    28
  ],
  "title": [
    28,
    30
  ],
  "validity": [
    28
  ],
  "item": [
    28,
    45
  ],
  "cost": [
    28,
    37
  ],
  "margin": [
    28,
    44
  ],
  "rules": [
    28,
    43,
    44,
    55
  ],
  "auto": [
    28,
    43
  ],
  "blended": [
    28
  ],
  "percentage": [
    28
  ],
  "signatures": [
    29
  ],
  "amendments": [
    29
  ],
  "rejected": [
    29,
    31
  ],
  "signed": [
    29,
    31,
    49
  ],
  "previous": [
    29
  ],
  "next": [
    29
  ],
  "versions": [
    29
  ],
  "facing": [
    30,
    31
  ],
  "initial": [
    30
  ],
  "superseded": [
    31
  ],
  "been": [
    31,
    37
  ],
  "pdfs": [
    31
  ],
  "past": [
    32
  ],
  "submitted": [
    32
  ],
  "information": [
    32
  ],
  "assignment": [
    33,
    41
  ],
  "ended": [
    33
  ],
  "tracking": [
    34,
    38
  ],
  "billable": [
    34
  ],
  "hours": [
    34
  ],
  "entries": [
    34,
    41
  ],
  "entry": [
    34,
    50,
    52
  ],
  "logged": [
    34
  ],
  "ready": [
    34
  ],
  "label": [
    35
  ],
  "bedrooms": [
    35
  ],
  "unitid": [
    35
  ],
  "occupied": [
    36
  ],
  "assignments": [
    37,
    55
  ],
  "agreed": [
    37
  ],
  "billed": [
    37
  ],
  "actual": [
    37
  ],
  "choose": [
    38,
    42,
    44,
    57
  ],
  "freelance": [
    38,
    39,
    46
  ],
  "general": [
    38
  ],
  "miscellaneous": [
    38
  ],
  "creation": [
    39
  ],
  "shortcuts": [
    39
  ],
  "intake": [
    39,
    46,
    47
  ],
  "upload": [
    40,
    57,
    58
  ],
  "automatically": [
    40
  ],
  "extracts": [
    40
  ],
  "image": [
    40
  ],
  "processing": [
    40
  ],
  "extracted": [
    40
  ],
  "matching": [
    40,
    56
  ],
  "retry": [
    40
  ],
  "failed": [
    40
  ],
  "records": [
    40
  ],
  "imported": [
    41,
    57
  ],
  "finish": [
    41
  ],
  "defer": [
    41
  ],
  "observed": [
    41
  ],
  "gaps": [
    41
  ],
  "confirm": [
    41,
    55
  ],
  "refundable": [
    41,
    50
  ],
  "deposit": [
    41
  ],
  "correct": [
    41
  ],
  "select": [
    42
  ],
  "resume": [
    42
  ],
  "another": [
    42
  ],
  "that": [
    43,
    56
  ],
  "import": [
    43,
    57
  ],
  "accept": [
    43
  ],
  "suggested": [
    43
  ],
  "agent": [
    43
  ],
  "generate": [
    43,
    45
  ],
  "suggestions": [
    43,
    57
  ],
  "settings": [
    44,
    45
  ],
  "user": [
    44
  ],
  "preferences": [
    44
  ],
  "methods": [
    44
  ],
  "templates": [
    44,
    45
  ],
  "address": [
    44,
    48
  ],
  "number": [
    44
  ],
  "website": [
    44
  ],
  "transfer": [
    44
  ],
  "paypal": [
    44
  ],
  "stripe": [
    44
  ],
  "text": [
    44
  ],
  "template": [
    44
  ],
  "logo": [
    44
  ],
  "placement": [
    44
  ],
  "configure": [
    44
  ],
  "used": [
    44
  ],
  "generation": [
    44
  ],
  "pause": [
    44
  ],
  "snooze": [
    44
  ],
  "dismiss": [
    44
  ],
  "checks": [
    44
  ],
  "questions": [
    44
  ],
  "reminders": [
    44
  ],
  "setup": [
    45
  ],
  "where": [
    45
  ],
  "users": [
    45
  ],
  "describe": [
    45
  ],
  "plain": [
    45
  ],
  "english": [
    45
  ],
  "generates": [
    45
  ],
  "library": [
    45
  ],
  "profession": [
    45
  ],
  "services": [
    45
  ],
  "sentences": [
    45
  ],
  "reusable": [
    45
  ],
  "generated": [
    45
  ],
  "saving": [
    45
  ],
  "skip": [
    45
  ],
  "later": [
    45
  ],
  "clients": [
    46
  ],
  "quick": [
    46
  ],
  "actions": [
    46
  ],
  "money": [
    46,
    57
  ],
  "unsent": [
    46
  ],
  "collected": [
    46
  ],
  "studio": [
    46
  ],
  "overall": [
    47
  ],
  "readiness": [
    47,
    48
  ],
  "browse": [
    47,
    55
  ],
  "documents": [
    47,
    58,
    59
  ],
  "step": [
    47
  ],
  "only": [
    47,
    56
  ],
  "tins": [
    47
  ],
  "locks": [
    47
  ],
  "verification": [
    47
  ],
  "imports": [
    47
  ],
  "grouped": [
    47
  ],
  "frozen": [
    47,
    51
  ],
  "workbooks": [
    47
  ],
  "bookkeeping": [
    47
  ],
  "lock": [
    47
  ],
  "candidates": [
    48
  ],
  "statuses": [
    48
  ],
  "excluded": [
    48
  ],
  "network": [
    48
  ],
  "potentially": [
    48
  ],
  "reportable": [
    48
  ],
  "missing": [
    48
  ],
  "mailing": [
    48
  ],
  "unlinked": [
    48
  ],
  "above": [
    48
  ],
  "reporting": [
    48
  ],
  "threshold": [
    48
  ],
  "allocation": [
    49
  ],
  "batch": [
    49,
    50
  ],
  "proposal": [
    49,
    53,
    54
  ],
  "routine": [
    49,
    50
  ],
  "allocations": [
    49,
    50
  ],
  "resolve": [
    49
  ],
  "treatments": [
    49
  ],
  "filing": [
    49
  ],
  "owners": [
    49
  ],
  "offsets": [
    49
  ],
  "exceptions": [
    49
  ],
  "discard": [
    49,
    53,
    54,
    56
  ],
  "revert": [
    49
  ],
  "closeid": [
    49,
    50
  ],
  "batches": [
    49,
    54
  ],
  "batchid": [
    49
  ],
  "reconcile": [
    50
  ],
  "periods": [
    50
  ],
  "split": [
    50,
    54,
    55
  ],
  "between": [
    50
  ],
  "deposits": [
    50
  ],
  "bridge": [
    50
  ],
  "handoff": [
    50,
    51
  ],
  "among": [
    50
  ],
  "candidate": [
    50
  ],
  "unresolved": [
    50
  ],
  "stage": [
    50
  ],
  "when": [
    50
  ],
  "velocity": [
    50
  ],
  "enabled": [
    50
  ],
  "workbook": [
    50
  ],
  "closes": [
    51
  ],
  "tracks": [
    51
  ],
  "reconciliation": [
    51
  ],
  "inspect": [
    52
  ],
  "separately": [
    52
  ],
  "contribution": [
    52
  ],
  "whole": [
    52
  ],
  "exact": [
    53,
    54,
    56
  ],
  "edits": [
    53
  ],
  "scoped": [
    53
  ],
  "approve": [
    53,
    54,
    56
  ],
  "backoffice": [
    53,
    54,
    56
  ],
  "values": [
    53
  ],
  "every": [
    53,
    54
  ],
  "changed": [
    53
  ],
  "entire": [
    53,
    54
  ],
  "proposed": [
    54
  ],
  "them": [
    54
  ],
  "together": [
    54
  ],
  "matched": [
    54
  ],
  "bulk": [
    55
  ],
  "duplicate": [
    55
  ],
  "unwanted": [
    55
  ],
  "edited": [
    55
  ],
  "competing": [
    55
  ],
  "future": [
    55
  ],
  "multiple": [
    55
  ],
  "move": [
    56
  ],
  "approving": [
    56
  ],
  "never": [
    56
  ],
  "runs": [
    56
  ],
  "files": [
    57
  ],
  "through": [
    57
  ],
  "assistant": [
    57
  ],
  "file": [
    57
  ],
  "signing": [
    57
  ],
  "confirming": [
    57
  ],
  "drop": [
    57
  ],
  "extract": [
    57
  ],
  "excel": [
    57
  ],
  "separate": [
    57
  ],
  "columns": [
    57
  ],
  "right": [
    57
  ],
  "will": [
    57
  ],
  "duplicates": [
    57
  ],
  "importing": [
    57
  ],
  "whether": [
    57
  ],
  "comparison": [
    57
  ],
  "available": [
    57
  ],
  "uploaded": [
    58
  ],
  "contracts": [
    58
  ],
  "insurance": [
    58
  ],
  "vendorid": [
    58
  ],
  "subcontractors": [
    59
  ]
}
