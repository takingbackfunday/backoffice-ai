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
    "route": "/bank-accounts",
    "title": "Bank accounts",
    "purpose": "View and manage bank accounts and cards, fetch transactions from supported banks, and manage remembered bank-browser data.",
    "jobsToBeDone": [
      "See all bank accounts and cards",
      "Add a new bank account manually",
      "Fetch the latest transactions from a supported Chase or N26 account",
      "Forget the trusted-device browser profile or learned export route"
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
      "Payee"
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
      "Workspace",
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
      "Workspace"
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
      "View total monthly rent and vacancy loss",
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
      "Workspace",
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
    "purpose": "View a single job — see linked quotes, invoices, work orders, cost margin summary, and manage subcontractor work orders.",
    "jobsToBeDone": [
      "See all invoices and quotes linked to a specific job",
      "View cost vs. revenue margin for this job",
      "Create a new work order for a subcontractor on this job",
      "Add a bill against an existing work order",
      "Change the job status (active, on hold, completed)",
      "See total billed, total cost, and margin percentage"
    ],
    "deepLinks": {},
    "reads": [
      "Job",
      "Invoice",
      "InvoiceLineItem",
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
      "Workspace",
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
    "purpose": "Create a new workspace — choose type (client, property, or other), name it, and set it up.",
    "jobsToBeDone": [
      "Create a new client project for a freelance client",
      "Create a new property project for a rental property",
      "Create a general other project for tracking miscellaneous expenses",
      "Set the project name and description"
    ],
    "deepLinks": {},
    "reads": [],
    "writes": [
      "Workspace",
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
    "purpose": "List all workspaces — CLIENT (freelance), PROPERTY, and OTHER — with creation shortcuts.",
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
    "purpose": "Manage user preferences, business info, payment methods, invoice templates, and invoice defaults with a live preview.",
    "jobsToBeDone": [
      "Change business name, address, email, phone, VAT number, or website",
      "Add or edit payment methods (bank transfer, PayPal, Stripe, custom)",
      "Set default text for invoice notes and payment instructions",
      "Choose an invoice template (logo placement) and toggle the text business name",
      "Configure margin rules used in quote generation"
    ],
    "deepLinks": {
      "business-name": "#business-name",
      "business-address": "#business-address",
      "invoice-template": "#invoice-template",
      "invoice-notes-default": "#invoice-notes-default",
      "payment-instructions": "#payment-instructions",
      "payment-methods": "#payment-methods",
      "margin-rules": "#margin-rules"
    },
    "reads": [
      "UserPreference",
      "MarginRule"
    ],
    "writes": [
      "UserPreference",
      "MarginRule"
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
      "Workspace"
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
      "Filter by account or project"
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
      "CategorizationRule"
    ],
    "relatedRoutes": [
      "/upload",
      "/rules",
      "/accounts"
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
      "Drop a CSV file from any bank to import transactions",
      "Fetch a CSV from a supported bank after signing in and confirming the date range",
      "Drop a PDF bank statement to extract and import transactions",
      "Import a CSV or Excel statement with separate money-out and money-in columns",
      "Use AI suggestions to map CSV columns to the right fields",
      "Preview which transactions will be imported and which are duplicates",
      "Trigger automatic categorisation via rules after import"
    ],
    "deepLinks": {},
    "reads": [
      "InstitutionSchema",
      "CategorizationRule"
    ],
    "writes": [
      "Transaction",
      "ImportBatch"
    ],
    "relatedRoutes": [
      "/transactions",
      "/rules"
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
    46,
    47
  ],
  "account": [
    0,
    1,
    2,
    10,
    53
  ],
  "manually": [
    0,
    2
  ],
  "bank": [
    0,
    1,
    2,
    14,
    39,
    40,
    41,
    43,
    46,
    49,
    53,
    55
  ],
  "financial": [
    0,
    1,
    5,
    6,
    12,
    41,
    46
  ],
  "type": [
    0,
    3,
    18,
    37,
    38
  ],
  "currency": [
    0,
    1,
    4,
    13,
    15,
    27
  ],
  "country": [
    0
  ],
  "opening": [
    0
  ],
  "balance": [
    0,
    4,
    5,
    6,
    7,
    14
  ],
  "checking": [
    0
  ],
  "savings": [
    0
  ],
  "business": [
    0,
    3,
    8,
    43
  ],
  "credit": [
    0,
    40
  ],
  "card": [
    0,
    47
  ],
  "accounts": [
    0,
    1,
    2,
    4,
    41,
    50
  ],
  "manage": [
    1,
    2,
    3,
    9,
    17,
    20,
    21,
    28,
    34,
    35,
    36,
    42,
    43,
    46,
    57
  ],
  "view": [
    1,
    2,
    11,
    12,
    14,
    17,
    19,
    21,
    22,
    28,
    30,
    31,
    33,
    34,
    35,
    39,
    42,
    51,
    52,
    54,
    56,
    57
  ],
  "balances": [
    1,
    16,
    45
  ],
  "types": [
    1
  ],
  "transaction": [
    1,
    3,
    9,
    10,
    14,
    39,
    51,
    53,
    54
  ],
  "counts": [
    1,
    9
  ],
  "with": [
    1,
    5,
    7,
    8,
    9,
    15,
    21,
    23,
    24,
    26,
    38,
    40,
    43,
    53,
    55,
    57
  ],
  "current": [
    1,
    31,
    34,
    35
  ],
  "manual": [
    1
  ],
  "what": [
    1
  ],
  "each": [
    1,
    3,
    18,
    32,
    50
  ],
  "uses": [
    1
  ],
  "cards": [
    2,
    45
  ],
  "fetch": [
    2,
    55
  ],
  "transactions": [
    2,
    3,
    10,
    12,
    15,
    42,
    49,
    51,
    52,
    53,
    54,
    55,
    56
  ],
  "from": [
    2,
    14,
    15,
    19,
    44,
    53,
    55
  ],
  "supported": [
    2,
    55
  ],
  "banks": [
    2
  ],
  "remembered": [
    2
  ],
  "browser": [
    2,
    5,
    55
  ],
  "data": [
    2,
    10,
    39
  ],
  "latest": [
    2,
    24
  ],
  "chase": [
    2,
    55
  ],
  "forget": [
    2
  ],
  "trusted": [
    2
  ],
  "device": [
    2,
    41
  ],
  "profile": [
    2,
    44,
    46
  ],
  "learned": [
    2
  ],
  "export": [
    2,
    8,
    10,
    49
  ],
  "route": [
    2
  ],
  "categories": [
    3,
    4,
    9,
    42,
    53
  ],
  "category": [
    3,
    4,
    9,
    10,
    12,
    40,
    51,
    53
  ],
  "groups": [
    3
  ],
  "rename": [
    3
  ],
  "reorder": [
    3,
    27,
    42
  ],
  "group": [
    3,
    10,
    40
  ],
  "delete": [
    3,
    8,
    9,
    33,
    39,
    42,
    53
  ],
  "existing": [
    3,
    6,
    13,
    17
  ],
  "within": [
    3
  ],
  "reset": [
    3
  ],
  "defaults": [
    3,
    43
  ],
  "specific": [
    3,
    11,
    15,
    17,
    24,
    38
  ],
  "many": [
    3
  ],
  "tagged": [
    3
  ],
  "dashboard": [
    4,
    11
  ],
  "overview": [
    4,
    11,
    25,
    45
  ],
  "finances": [
    4
  ],
  "kpis": [
    4
  ],
  "cashflow": [
    4
  ],
  "chart": [
    4
  ],
  "worth": [
    4
  ],
  "expenses": [
    4,
    10,
    12,
    37,
    49
  ],
  "income": [
    4,
    5,
    6,
    9,
    10,
    12
  ],
  "glance": [
    4
  ],
  "over": [
    4
  ],
  "custom": [
    4,
    43
  ],
  "date": [
    4,
    6,
    12,
    13,
    15,
    39,
    53,
    55
  ],
  "range": [
    4,
    12,
    55
  ],
  "track": [
    4,
    14,
    20,
    22,
    30,
    33,
    46
  ],
  "across": [
    4,
    10,
    11,
    46,
    57
  ],
  "expense": [
    4,
    12,
    15
  ],
  "period": [
    4,
    8,
    10,
    27,
    41,
    46,
    49
  ],
  "switch": [
    4
  ],
  "display": [
    4,
    10
  ],
  "statement": [
    5,
    6,
    46,
    49,
    55
  ],
  "detail": [
    5,
    14,
    16,
    17,
    26,
    28,
    31,
    32,
    34,
    38,
    49,
    56,
    57
  ],
  "work": [
    5,
    17,
    18,
    21,
    22,
    25,
    36,
    38,
    44,
    45,
    49,
    56,
    57
  ],
  "interim": [
    5,
    6
  ],
  "scope": [
    5
  ],
  "dates": [
    5,
    13,
    15,
    19,
    40,
    41
  ],
  "anchors": [
    5
  ],
  "roll": [
    5,
    11
  ],
  "forward": [
    5
  ],
  "ties": [
    5
  ],
  "classification": [
    5,
    47
  ],
  "roles": [
    5
  ],
  "debt": [
    5,
    52
  ],
  "schedule": [
    5,
    7,
    8
  ],
  "fixed": [
    5,
    7,
    18
  ],
  "assets": [
    5,
    7
  ],
  "then": [
    5,
    51,
    52,
    54,
    55
  ],
  "review": [
    5,
    14,
    26,
    27,
    28,
    40,
    41,
    44,
    46,
    47,
    48,
    49,
    51,
    52,
    54,
    55
  ],
  "freeze": [
    5,
    49
  ],
  "issue": [
    5,
    13,
    15,
    21
  ],
  "lender": [
    5,
    6
  ],
  "package": [
    5,
    6
  ],
  "enter": [
    5,
    46
  ],
  "dated": [
    5
  ],
  "evidence": [
    5,
    40
  ],
  "clear": [
    5
  ],
  "breaks": [
    5
  ],
  "classify": [
    5
  ],
  "unclassified": [
    5
  ],
  "activity": [
    5
  ],
  "other": [
    5,
    37,
    38
  ],
  "items": [
    5,
    7,
    13,
    14,
    15,
    26,
    27,
    28,
    40,
    44
  ],
  "payment": [
    5,
    13,
    14,
    15,
    43,
    45,
    52,
    57
  ],
  "rule": [
    5,
    53
  ],
  "propose": [
    5
  ],
  "principal": [
    5,
    52
  ],
  "interest": [
    5,
    52
  ],
  "splits": [
    5,
    50
  ],
  "anchored": [
    5
  ],
  "owner": [
    5,
    40,
    49,
    51
  ],
  "entered": [
    5
  ],
  "sheet": [
    5,
    6
  ],
  "equity": [
    5
  ],
  "compare": [
    5,
    10,
    40,
    51,
    52,
    54
  ],
  "prior": [
    5
  ],
  "full": [
    5,
    21,
    23
  ],
  "year": [
    5,
    6,
    8,
    46,
    47,
    49,
    50
  ],
  "profit": [
    5
  ],
  "loss": [
    5,
    11
  ],
  "record": [
    5,
    7,
    14,
    19
  ],
  "variance": [
    5
  ],
  "notes": [
    5,
    13,
    15,
    43,
    53
  ],
  "draft": [
    5,
    14,
    15,
    16,
    18,
    20,
    27,
    30,
    45
  ],
  "snapshot": [
    5
  ],
  "side": [
    5
  ],
  "statements": [
    5,
    6,
    46
  ],
  "setid": [
    5
  ],
  "list": [
    6,
    16,
    18,
    19,
    30,
    32,
    36,
    38,
    50
  ],
  "sets": [
    6,
    51
  ],
  "create": [
    6,
    7,
    15,
    16,
    17,
    18,
    20,
    21,
    22,
    26,
    28,
    29,
    30,
    34,
    36,
    37,
    38,
    42,
    45,
    53,
    56
  ],
  "entity": [
    6
  ],
  "find": [
    6,
    47,
    50
  ],
  "issued": [
    6,
    46
  ],
  "revision": [
    6
  ],
  "maintain": [
    7
  ],
  "property": [
    7,
    8,
    11,
    15,
    16,
    19,
    20,
    22,
    24,
    25,
    32,
    35,
    37,
    38,
    50,
    54
  ],
  "asset": [
    7
  ],
  "register": [
    7
  ],
  "macrs": [
    7
  ],
  "classes": [
    7
  ],
  "placed": [
    7
  ],
  "service": [
    7,
    44
  ],
  "basis": [
    7
  ],
  "recommended": [
    7
  ],
  "schedules": [
    7
  ],
  "attended": [
    7,
    55
  ],
  "promotion": [
    7
  ],
  "ledger": [
    7,
    49,
    51,
    53
  ],
  "lines": [
    7,
    49,
    52,
    53
  ],
  "monthly": [
    7,
    11
  ],
  "depreciation": [
    7
  ],
  "posting": [
    7
  ],
  "disposals": [
    7
  ],
  "legacy": [
    7
  ],
  "conversion": [
    7
  ],
  "edit": [
    7,
    8,
    13,
    14,
    20,
    25,
    27,
    30,
    31,
    33,
    34,
    39,
    42,
    43,
    53,
    56
  ],
  "land": [
    7
  ],
  "buildings": [
    7
  ],
  "personal": [
    7
  ],
  "preparer": [
    7,
    47
  ],
  "elections": [
    7
  ],
  "preview": [
    7,
    40,
    43,
    49,
    55
  ],
  "quarter": [
    7
  ],
  "test": [
    7
  ],
  "promote": [
    7
  ],
  "capitalized": [
    7
  ],
  "repair": [
    7
  ],
  "into": [
    7,
    15,
    53
  ],
  "post": [
    7
  ],
  "annual": [
    7
  ],
  "convert": [
    7,
    15,
    28
  ],
  "once": [
    7,
    21
  ],
  "mileage": [
    8
  ],
  "trips": [
    8
  ],
  "substantiation": [
    8
  ],
  "fields": [
    8,
    55
  ],
  "standard": [
    8
  ],
  "rate": [
    8
  ],
  "deductions": [
    8
  ],
  "feeds": [
    8
  ],
  "line": [
    8,
    13,
    14,
    15,
    26,
    27,
    28
  ],
  "close": [
    8,
    46,
    48,
    49,
    50
  ],
  "vehicle": [
    8
  ],
  "labels": [
    8
  ],
  "filter": [
    8,
    12,
    16,
    22,
    45,
    53
  ],
  "deduction": [
    8
  ],
  "summary": [
    8,
    12,
    17,
    25
  ],
  "trip": [
    8
  ],
  "payees": [
    9,
    42,
    47
  ],
  "assign": [
    9,
    21,
    22,
    36,
    42
  ],
  "default": [
    9,
    43
  ],
  "vendors": [
    9,
    47,
    56,
    57
  ],
  "merchants": [
    9
  ],
  "sources": [
    9
  ],
  "their": [
    9,
    18,
    30,
    36,
    38,
    44,
    53,
    57
  ],
  "change": [
    9,
    13,
    17,
    26,
    36,
    43,
    46,
    51,
    54
  ],
  "payee": [
    9,
    10,
    53
  ],
  "search": [
    9,
    53
  ],
  "name": [
    9,
    25,
    31,
    37,
    43
  ],
  "unused": [
    9
  ],
  "pivot": [
    10
  ],
  "table": [
    10
  ],
  "flexible": [
    10
  ],
  "slicing": [
    10
  ],
  "aggregating": [
    10
  ],
  "dimension": [
    10
  ],
  "project": [
    10,
    12,
    15,
    16,
    18,
    25,
    29,
    30,
    33,
    36,
    37,
    38,
    51,
    53,
    54
  ],
  "time": [
    10,
    18,
    33,
    44
  ],
  "different": [
    10
  ],
  "dimensions": [
    10
  ],
  "toggle": [
    10,
    43
  ],
  "subtotals": [
    10
  ],
  "grand": [
    10
  ],
  "totals": [
    10,
    12,
    16,
    30,
    33,
    47
  ],
  "decimal": [
    10
  ],
  "save": [
    10,
    13,
    15,
    27
  ],
  "load": [
    10
  ],
  "named": [
    10
  ],
  "presets": [
    10
  ],
  "portfolio": [
    11
  ],
  "showing": [
    11
  ],
  "occupancy": [
    11,
    25,
    35
  ],
  "rates": [
    11,
    27
  ],
  "rent": [
    11,
    19,
    20,
    25,
    31,
    34,
    35,
    40,
    49
  ],
  "maintenance": [
    11,
    21,
    22,
    25,
    31,
    34
  ],
  "properties": [
    11
  ],
  "total": [
    11,
    17,
    26,
    28,
    33,
    57
  ],
  "vacancy": [
    11
  ],
  "check": [
    11,
    19,
    22,
    30,
    31,
    32,
    34,
    36,
    40,
    46,
    51,
    52,
    54
  ],
  "which": [
    11,
    19,
    21,
    22,
    24,
    30,
    32,
    35,
    36,
    42,
    45,
    55
  ],
  "leases": [
    11,
    19,
    25,
    31,
    32
  ],
  "expiring": [
    11,
    19,
    32,
    35
  ],
  "soon": [
    11,
    19,
    35
  ],
  "open": [
    11,
    21,
    22,
    31,
    34,
    40
  ],
  "requests": [
    11,
    22,
    31,
    34
  ],
  "navigate": [
    11,
    14,
    16,
    18,
    19,
    22,
    24,
    25,
    26,
    30,
    32,
    35,
    38,
    57
  ],
  "financials": [
    12,
    25
  ],
  "single": [
    12,
    14,
    17,
    21,
    23,
    25,
    31,
    34,
    54,
    56
  ],
  "receipts": [
    12,
    39,
    40,
    46
  ],
  "categorisation": [
    12,
    42,
    53,
    55
  ],
  "attributed": [
    12
  ],
  "this": [
    12,
    15,
    16,
    17,
    18,
    20,
    21,
    23,
    28,
    31,
    33,
    34,
    36,
    56
  ],
  "categorise": [
    12,
    42,
    53
  ],
  "linked": [
    12,
    17,
    56
  ],
  "projects": [
    12,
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
    53
  ],
  "slug": [
    12,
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
    36
  ],
  "invoice": [
    13,
    14,
    15,
    16,
    28,
    31,
    33,
    43,
    45,
    54
  ],
  "modify": [
    13,
    26,
    27
  ],
  "instructions": [
    13,
    15,
    43
  ],
  "remove": [
    13,
    27
  ],
  "sales": [
    13,
    15
  ],
  "update": [
    13,
    21,
    46
  ],
  "terms": [
    13,
    27
  ],
  "changes": [
    13,
    14,
    54
  ],
  "download": [
    13,
    14,
    15,
    16,
    27,
    28,
    30,
    46,
    47
  ],
  "updated": [
    13
  ],
  "invoices": [
    13,
    14,
    15,
    16,
    17,
    18,
    25,
    31,
    34,
    45
  ],
  "invoiceid": [
    13,
    14
  ],
  "history": [
    14,
    23,
    31,
    34,
    57
  ],
  "status": [
    14,
    16,
    17,
    18,
    19,
    21,
    25,
    28,
    30,
    31,
    32,
    35,
    36,
    45,
    51,
    52,
    54
  ],
  "send": [
    14,
    15,
    23,
    28,
    30,
    31,
    32
  ],
  "your": [
    14,
    15,
    30,
    44
  ],
  "email": [
    14,
    15,
    25,
    28,
    30,
    31,
    43
  ],
  "primary": [
    14
  ],
  "flow": [
    14
  ],
  "overflow": [
    14
  ],
  "menu": [
    14
  ],
  "sent": [
    14,
    16,
    28,
    30,
    45
  ],
  "paid": [
    14,
    16,
    31,
    34,
    57
  ],
  "outstanding": [
    14,
    25,
    31,
    34,
    36,
    45
  ],
  "mark": [
    14,
    28,
    34,
    45
  ],
  "optional": [
    14,
    28
  ],
  "stepper": [
    14
  ],
  "link": [
    14,
    15,
    29,
    39
  ],
  "void": [
    14,
    16
  ],
  "renegotiate": [
    14
  ],
  "page": [
    14,
    16,
    25,
    26,
    32,
    38,
    57
  ],
  "make": [
    14
  ],
  "client": [
    15,
    16,
    18,
    25,
    28,
    29,
    30,
    33,
    36,
    37,
    38,
    45
  ],
  "apply": [
    15,
    27,
    48,
    51,
    52,
    54
  ],
  "tagging": [
    15
  ],
  "overdue": [
    16,
    45
  ],
  "aging": [
    16
  ],
  "inline": [
    16
  ],
  "marks": [
    16
  ],
  "pending": [
    16
  ],
  "drafts": [
    16
  ],
  "quotes": [
    17,
    18,
    25,
    26,
    27,
    28,
    29,
    30
  ],
  "orders": [
    17,
    18,
    25,
    36,
    56,
    57
  ],
  "cost": [
    17,
    27,
    36
  ],
  "margin": [
    17,
    27,
    43
  ],
  "subcontractor": [
    17,
    36,
    38,
    45,
    57
  ],
  "revenue": [
    17
  ],
  "order": [
    17,
    21,
    22,
    26,
    36,
    38,
    45,
    56
  ],
  "bill": [
    17,
    21,
    36,
    38,
    45
  ],
  "against": [
    17,
    33,
    36,
    49
  ],
  "active": [
    17,
    18,
    19,
    20,
    25,
    29,
    32
  ],
  "hold": [
    17,
    18
  ],
  "completed": [
    17,
    18,
    21,
    22,
    36
  ],
  "billed": [
    17,
    36
  ],
  "percentage": [
    17,
    27
  ],
  "jobs": [
    17,
    18,
    25,
    33
  ],
  "jobid": [
    17
  ],
  "billing": [
    18
  ],
  "details": [
    18,
    19,
    20,
    22,
    25,
    29,
    31,
    34,
    56
  ],
  "price": [
    18
  ],
  "materials": [
    18
  ],
  "retainer": [
    18
  ],
  "start": [
    19,
    24,
    29,
    50
  ],
  "amounts": [
    19,
    45,
    49,
    53
  ],
  "tenant": [
    19,
    23,
    24,
    31,
    32,
    34,
    35
  ],
  "expired": [
    19
  ],
  "month": [
    19,
    34
  ],
  "amount": [
    19,
    34,
    35,
    36,
    39
  ],
  "lease": [
    19,
    23,
    25,
    31,
    32,
    34,
    35
  ],
  "term": [
    19
  ],
  "unit": [
    19,
    20,
    21,
    22,
    23,
    25,
    32,
    34,
    35
  ],
  "listings": [
    20
  ],
  "rental": [
    20,
    34,
    35,
    37,
    50
  ],
  "vacant": [
    20,
    34,
    35
  ],
  "units": [
    20,
    25,
    27,
    34,
    35
  ],
  "publish": [
    20
  ],
  "applicant": [
    20
  ],
  "enquiries": [
    20
  ],
  "listing": [
    20
  ],
  "description": [
    20,
    21,
    37,
    44,
    53
  ],
  "photos": [
    20
  ],
  "unpublish": [
    20
  ],
  "request": [
    21,
    22
  ],
  "bills": [
    21,
    46,
    56
  ],
  "priority": [
    21,
    22
  ],
  "vendor": [
    21,
    22,
    36,
    39,
    46,
    47,
    56,
    57
  ],
  "progress": [
    21,
    22,
    46
  ],
  "associated": [
    21
  ],
  "requestid": [
    21
  ],
  "board": [
    22,
    35
  ],
  "have": [
    22,
    24,
    30,
    32,
    36
  ],
  "assigned": [
    22,
    32,
    56
  ],
  "conversation": [
    23,
    24
  ],
  "message": [
    23,
    24,
    31,
    32
  ],
  "thread": [
    23,
    24
  ],
  "receive": [
    23
  ],
  "messages": [
    23,
    24
  ],
  "read": [
    23
  ],
  "context": [
    23
  ],
  "alongside": [
    23
  ],
  "tenantid": [
    23,
    31
  ],
  "inbox": [
    24
  ],
  "threads": [
    24
  ],
  "individual": [
    24
  ],
  "conversations": [
    24
  ],
  "place": [
    24
  ],
  "identify": [
    24
  ],
  "tenants": [
    24,
    25,
    31,
    32
  ],
  "unread": [
    24
  ],
  "shows": [
    25
  ],
  "info": [
    25,
    31,
    32,
    34,
    43,
    56,
    57
  ],
  "upcoming": [
    25
  ],
  "renewals": [
    25
  ],
  "contact": [
    25,
    31,
    32,
    56,
    57
  ],
  "phone": [
    25,
    31,
    43
  ],
  "company": [
    25
  ],
  "quote": [
    26,
    27,
    28,
    29,
    30,
    43,
    44
  ],
  "amendment": [
    26,
    28
  ],
  "accepted": [
    26,
    28,
    30
  ],
  "adjusted": [
    26
  ],
  "pricing": [
    26,
    27,
    28
  ],
  "descriptions": [
    26
  ],
  "quantities": [
    26,
    27
  ],
  "prices": [
    26,
    27
  ],
  "before": [
    26,
    44,
    51,
    54,
    55
  ],
  "submitting": [
    26
  ],
  "quoteid": [
    26,
    27,
    28
  ],
  "amend": [
    26
  ],
  "editor": [
    27
  ],
  "sections": [
    27,
    28
  ],
  "costs": [
    27,
    36
  ],
  "tags": [
    27
  ],
  "title": [
    27,
    29
  ],
  "validity": [
    27
  ],
  "item": [
    27,
    44
  ],
  "rules": [
    27,
    42,
    43,
    55
  ],
  "auto": [
    27,
    42
  ],
  "blended": [
    27
  ],
  "signatures": [
    28
  ],
  "amendments": [
    28
  ],
  "rejected": [
    28,
    30
  ],
  "signed": [
    28,
    30,
    48
  ],
  "previous": [
    28
  ],
  "next": [
    28
  ],
  "versions": [
    28
  ],
  "facing": [
    29,
    30
  ],
  "initial": [
    29
  ],
  "superseded": [
    30
  ],
  "been": [
    30,
    36
  ],
  "pdfs": [
    30
  ],
  "past": [
    31
  ],
  "submitted": [
    31
  ],
  "information": [
    31
  ],
  "assignment": [
    32,
    40
  ],
  "ended": [
    32
  ],
  "tracking": [
    33,
    37
  ],
  "billable": [
    33
  ],
  "hours": [
    33
  ],
  "entries": [
    33,
    40
  ],
  "entry": [
    33,
    49
  ],
  "logged": [
    33
  ],
  "ready": [
    33
  ],
  "label": [
    34
  ],
  "bedrooms": [
    34
  ],
  "unitid": [
    34
  ],
  "occupied": [
    35
  ],
  "assignments": [
    36
  ],
  "agreed": [
    36
  ],
  "actual": [
    36
  ],
  "workspace": [
    37
  ],
  "choose": [
    37,
    41,
    43
  ],
  "freelance": [
    37,
    38,
    45
  ],
  "general": [
    37
  ],
  "miscellaneous": [
    37
  ],
  "workspaces": [
    38
  ],
  "creation": [
    38
  ],
  "shortcuts": [
    38
  ],
  "intake": [
    38,
    45,
    46
  ],
  "upload": [
    39,
    55,
    56
  ],
  "automatically": [
    39
  ],
  "extracts": [
    39
  ],
  "receipt": [
    39,
    40,
    51,
    52,
    54
  ],
  "image": [
    39
  ],
  "processing": [
    39
  ],
  "extracted": [
    39
  ],
  "matching": [
    39,
    54
  ],
  "retry": [
    39
  ],
  "failed": [
    39
  ],
  "records": [
    39
  ],
  "imported": [
    40,
    55
  ],
  "decisions": [
    40
  ],
  "finish": [
    40
  ],
  "defer": [
    40
  ],
  "observed": [
    40
  ],
  "gaps": [
    40
  ],
  "confirm": [
    40
  ],
  "refundable": [
    40,
    49
  ],
  "deposit": [
    40
  ],
  "correct": [
    40
  ],
  "select": [
    41
  ],
  "resume": [
    41
  ],
  "saved": [
    41,
    48
  ],
  "another": [
    41
  ],
  "that": [
    42,
    54
  ],
  "import": [
    42,
    55
  ],
  "accept": [
    42
  ],
  "suggested": [
    42
  ],
  "agent": [
    42
  ],
  "generate": [
    42,
    44
  ],
  "suggestions": [
    42,
    55
  ],
  "settings": [
    43,
    44
  ],
  "user": [
    43
  ],
  "preferences": [
    43
  ],
  "methods": [
    43
  ],
  "templates": [
    43,
    44
  ],
  "live": [
    43
  ],
  "address": [
    43,
    47
  ],
  "number": [
    43
  ],
  "website": [
    43
  ],
  "transfer": [
    43
  ],
  "paypal": [
    43
  ],
  "stripe": [
    43
  ],
  "text": [
    43
  ],
  "template": [
    43
  ],
  "logo": [
    43
  ],
  "placement": [
    43
  ],
  "configure": [
    43
  ],
  "used": [
    43
  ],
  "generation": [
    43
  ],
  "first": [
    44
  ],
  "setup": [
    44
  ],
  "where": [
    44
  ],
  "users": [
    44
  ],
  "describe": [
    44
  ],
  "plain": [
    44
  ],
  "english": [
    44
  ],
  "generates": [
    44
  ],
  "library": [
    44
  ],
  "profession": [
    44
  ],
  "services": [
    44
  ],
  "sentences": [
    44
  ],
  "reusable": [
    44
  ],
  "generated": [
    44
  ],
  "saving": [
    44
  ],
  "skip": [
    44
  ],
  "later": [
    44
  ],
  "clients": [
    45
  ],
  "quick": [
    45
  ],
  "actions": [
    45
  ],
  "money": [
    45,
    55
  ],
  "unsent": [
    45
  ],
  "collected": [
    45
  ],
  "studio": [
    45
  ],
  "overall": [
    46
  ],
  "readiness": [
    46,
    47
  ],
  "browse": [
    46,
    53
  ],
  "documents": [
    46,
    56,
    57
  ],
  "step": [
    46
  ],
  "only": [
    46,
    54
  ],
  "tins": [
    46
  ],
  "locks": [
    46
  ],
  "verification": [
    46
  ],
  "imports": [
    46
  ],
  "grouped": [
    46
  ],
  "frozen": [
    46,
    50
  ],
  "workbooks": [
    46
  ],
  "bookkeeping": [
    46
  ],
  "lock": [
    46
  ],
  "candidates": [
    47
  ],
  "statuses": [
    47
  ],
  "excluded": [
    47
  ],
  "network": [
    47
  ],
  "payments": [
    47,
    52,
    56
  ],
  "potentially": [
    47
  ],
  "reportable": [
    47
  ],
  "missing": [
    47
  ],
  "mailing": [
    47
  ],
  "unlinked": [
    47
  ],
  "above": [
    47
  ],
  "reporting": [
    47
  ],
  "threshold": [
    47
  ],
  "allocation": [
    48
  ],
  "batch": [
    48,
    49
  ],
  "proposal": [
    48,
    51,
    52
  ],
  "routine": [
    48,
    49
  ],
  "allocations": [
    48,
    49
  ],
  "resolve": [
    48
  ],
  "treatments": [
    48
  ],
  "filing": [
    48
  ],
  "owners": [
    48
  ],
  "offsets": [
    48
  ],
  "exceptions": [
    48
  ],
  "discard": [
    48,
    51,
    52,
    54
  ],
  "revert": [
    48
  ],
  "closeid": [
    48,
    49
  ],
  "batches": [
    48,
    52
  ],
  "batchid": [
    48
  ],
  "reconcile": [
    49
  ],
  "periods": [
    49
  ],
  "split": [
    49,
    52,
    53
  ],
  "between": [
    49
  ],
  "deposits": [
    49
  ],
  "bridge": [
    49
  ],
  "handoff": [
    49,
    50
  ],
  "among": [
    49
  ],
  "candidate": [
    49
  ],
  "unresolved": [
    49
  ],
  "stage": [
    49
  ],
  "when": [
    49
  ],
  "velocity": [
    49
  ],
  "enabled": [
    49
  ],
  "workbook": [
    49
  ],
  "closes": [
    50
  ],
  "tracks": [
    50
  ],
  "reconciliation": [
    50
  ],
  "exact": [
    51,
    52,
    54
  ],
  "edits": [
    51
  ],
  "scoped": [
    51
  ],
  "approve": [
    51,
    52,
    54
  ],
  "backoffice": [
    51,
    52,
    54
  ],
  "after": [
    51,
    54,
    55
  ],
  "values": [
    51
  ],
  "every": [
    51,
    52
  ],
  "changed": [
    51
  ],
  "entire": [
    51,
    52
  ],
  "proposed": [
    52
  ],
  "them": [
    52
  ],
  "together": [
    52
  ],
  "matched": [
    52
  ],
  "bulk": [
    53
  ],
  "duplicate": [
    53
  ],
  "unwanted": [
    53
  ],
  "edited": [
    53
  ],
  "move": [
    54
  ],
  "approving": [
    54
  ],
  "never": [
    54
  ],
  "runs": [
    54
  ],
  "files": [
    55
  ],
  "through": [
    55
  ],
  "assistant": [
    55
  ],
  "drop": [
    55
  ],
  "file": [
    55
  ],
  "signing": [
    55
  ],
  "confirming": [
    55
  ],
  "extract": [
    55
  ],
  "excel": [
    55
  ],
  "separate": [
    55
  ],
  "columns": [
    55
  ],
  "right": [
    55
  ],
  "will": [
    55
  ],
  "duplicates": [
    55
  ],
  "trigger": [
    55
  ],
  "automatic": [
    55
  ],
  "uploaded": [
    56
  ],
  "contracts": [
    56
  ],
  "insurance": [
    56
  ],
  "vendorid": [
    56
  ],
  "subcontractors": [
    57
  ]
}
