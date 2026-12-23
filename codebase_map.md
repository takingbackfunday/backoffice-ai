# Codebase Map

Navigation guide for Claude Code. No prose — just entry points, file paths, and the links between them.
Keep this updated when feature areas are added or moved.

---

## Pages (UI routes)

| Route | Page file | Client component |
|---|---|---|
| `/` | `src/app/page.tsx` | — (redirects) |
| `/dashboard` | `src/app/dashboard/page.tsx` | `src/components/dashboard/dashboard-client.tsx` |
| `/categories` | `src/app/categories/page.tsx` | `src/components/categories/business-type-picker.tsx`, `src/components/categories/category-manager.tsx` |
| `/transactions` | `src/app/transactions/page.tsx` | `src/components/transactions/transaction-table.tsx` |
| `/upload` | `src/app/upload/page.tsx` | `src/components/upload/upload-page-client.tsx` |
| `/rules` | `src/app/rules/page.tsx` | `src/components/rules/rules-manager.tsx` |
| `/pivot` | `src/app/pivot/page.tsx` | `src/components/pivot/pivot-page-client.tsx` |
| `/receipts` | `src/app/receipts/page.tsx` | `src/components/receipts/receipts-page-client.tsx` |
| `/studio` | `src/app/studio/page.tsx` | `src/components/studio/studio-client.tsx` |
| `/portfolio` | `src/app/portfolio/page.tsx` | `src/components/portfolio/portfolio-client.tsx` |
| `/projects` | `src/app/projects/page.tsx` | `src/components/projects/project-list.tsx` |
| `/projects/[slug]` | `src/app/projects/[slug]/page.tsx` | `src/components/projects/project-detail-header.tsx` |
| `/projects/[slug]/invoices` | `src/app/projects/[slug]/invoices/page.tsx` | `src/components/projects/invoice-list.tsx` |
| `/projects/[slug]/invoices/new` | `src/app/projects/[slug]/invoices/new/page.tsx` | `src/components/projects/invoice-editor.tsx` |
| `/projects/[slug]/invoices/[id]` | `src/app/projects/[slug]/invoices/[invoiceId]/page.tsx` | `src/components/projects/invoice-detail-client.tsx` |
| `/projects/[slug]/invoices/[id]/edit` | `src/app/projects/[slug]/invoices/[invoiceId]/edit/page.tsx` | `src/components/projects/invoice-editor.tsx` |
| `/projects/[slug]/quotes` | `src/app/projects/[slug]/quotes/page.tsx` | `src/components/projects/quote-list.tsx` |
| `/projects/[slug]/quotes/[quoteId]` | `src/app/projects/[slug]/quotes/[quoteId]/page.tsx` | `src/components/projects/quote-detail-client.tsx` |
| `/projects/[slug]/quotes/[quoteId]/generate` | `src/app/projects/[slug]/quotes/[quoteId]/generate/page.tsx` | `src/components/projects/quote-generator.tsx` |
| `/projects/[slug]/jobs` | `src/app/projects/[slug]/jobs/page.tsx` | `src/components/projects/job-list.tsx` |
| `/projects/[slug]/work-orders` | `src/app/projects/[slug]/work-orders/page.tsx` | `src/components/projects/work-order-list.tsx` |
| `/projects/[slug]/units` | `src/app/projects/[slug]/units/page.tsx` | `src/components/projects/unit-board.tsx` |
| `/projects/[slug]/units/[unitId]` | `src/app/projects/[slug]/units/[unitId]/page.tsx` | `src/components/projects/unit-detail-client.tsx` |
| `/projects/[slug]/leases` | `src/app/projects/[slug]/leases/page.tsx` | `src/components/projects/lease-list.tsx` |
| `/projects/[slug]/tenants` | `src/app/projects/[slug]/tenants/page.tsx` | `src/components/projects/tenants-applicants-client.tsx` |
| `/projects/[slug]/tenants/[id]` | `src/app/projects/[slug]/tenants/[tenantId]/page.tsx` | `src/components/projects/tenant-detail-client.tsx` |
| `/projects/[slug]/maintenance` | `src/app/projects/[slug]/maintenance/page.tsx` | `src/components/projects/maintenance-board.tsx` |
| `/projects/[slug]/maintenance/[requestId]` | `src/app/projects/[slug]/maintenance/[requestId]/page.tsx` | `src/components/projects/work-order-panel.tsx` |
| `/vendors` | `src/app/vendors/page.tsx` | `src/components/vendors/vendor-list.tsx` |
| `/vendors/[vendorId]` | `src/app/vendors/[vendorId]/page.tsx` | `src/components/vendors/vendor-detail.tsx` |
| `/projects/[slug]/messages` | `src/app/projects/[slug]/messages/page.tsx` | `src/components/projects/messages-inbox.tsx` |
| `/projects/[slug]/listings` | `src/app/projects/[slug]/listings/page.tsx` | `src/components/projects/listings-client.tsx` |
| `/accounts` | `src/app/accounts/page.tsx` | `src/components/accounts/accounts-client.tsx` |
| `/bank-accounts` | `src/app/bank-accounts/page.tsx` | `src/components/bank-accounts/bank-accounts-client.tsx` |
| `/payees` | `src/app/payees/page.tsx` | `src/components/payees/payee-manager.tsx` |
| `/tax` | `src/app/tax/page.tsx` | `src/components/tax-hub/tax-progress-section.tsx`, `src/components/tax-hub/tax-documents-section.tsx`, `src/components/tax-hub/vendor-tin-panel.tsx` |
| `/settings` | `src/app/settings/page.tsx` | `src/components/settings/` (multiple) |
| `/portal` | `src/app/portal/page.tsx` | `src/components/portal/` |
| `/apply/[slug]/application` | `src/app/(public)/apply/[slug]/application/page.tsx` | `src/components/public/application-form-client.tsx` |
| `/apply/docs/[token]` | `src/app/(public)/apply/docs/[token]/page.tsx` | `src/components/public/doc-upload-client.tsx` |
| `/sign/[token]` | `src/app/(public)/sign/[token]/page.tsx` | `src/components/public/lease-signing-client.tsx` |

Every page listed above has a sibling `page.capabilities.ts` file in the same directory. That file is the authoritative one-liner on what the page does, its jobs-to-be-done, Prisma models it reads/writes, and deep-link anchors. Read it before modifying a page. Run `pnpm run build:capabilities` after adding or editing any sidecar to regenerate `src/lib/agent/site-capabilities.generated.ts`.

---

## Feature entry points

### Transactions

| Task | File |
|---|---|
| Table orchestrator | `src/components/transactions/transaction-table.tsx` |
| Data fetching / pagination / filters / sort | `src/components/transactions/hooks/use-transaction-data.ts` |
| Inline edit + make-rule snap | `src/components/transactions/hooks/use-inline-edit.ts` |
| Bulk select / delete | `src/components/transactions/hooks/use-bulk-select.ts` |
| NL (AI) search | `src/components/transactions/hooks/use-nl-search.ts` |
| Cell components | `src/components/transactions/cells/{text,payee,category,funnel-icon}.tsx` |
| Row components | `src/components/transactions/rows/{transaction-row,new-row}.tsx` |
| Fetch list | `GET /api/transactions` → `src/app/api/transactions/route.ts` |
| Edit single | `PATCH /api/transactions/[id]` → `src/app/api/transactions/[id]/route.ts` |
| CSV upload step 1 (parse) | `src/components/upload/csv-dropzone.tsx` (also accepts Excel → sheet picker, and PDF → `POST /api/upload/pdf`) |
| Excel workbook → CSV | `src/lib/excel.ts` → `listExcelSheets()` + `excelSheetToCsv()` (SheetJS, dynamic-imported client-side; formatted cell text, not raw serials). Multi-sheet workbooks pause in the dropzone until the user picks a sheet; the chosen sheet becomes CSV text and flows through the normal CSV pipeline |
| PDF statement → CSV | `POST /api/upload/pdf` → `src/lib/ocr/extract-statement.ts` (`extractStatementRowsFromPdf` via OpenRouter `file-parser` + LLM; `parseStatementRows` throws `StatementParseError` on malformed LLM output) |
| CSV structure detection | `src/lib/csv-structure.ts` → `analyzeCsv()` (delimiter sniffing, header-region detection past summary preambles, headerless fallback), `repairRow()` (re-joins rows shifted by unquoted commas / split thousands), `findStatementTotals()` — used by dropzone, mapper, and processCSV |
| CSV row normalization (dates/amounts) | `src/lib/csv-processor.ts` → `processCSV()` (consumes `analyzeCsv`), `parseAmount()` (re-exported from `src/lib/amount.ts`, format-aware US/EU — also used by PDF extraction) |
| Date format auto-detection | `src/lib/date-format.ts` → `detectDateFormat()` (column-wide, flags MM/DD-vs-DD/MM ambiguity), `parseDateWithFormat()`, `parseDateStructured()`, `parseDateFallback()` — `CsvMapping.dateFormat` is optional; no UI picker. Auto mode never uses the native `Date` parser (it invents dates from prose); it's reserved for legacy unrecognised explicit format ids |
| CSV upload step 2 (column map + LLM) | `src/components/upload/column-mapper.tsx` → `POST /api/llm/validate-mapping` |
| CSV upload step 3 (preview) | `src/components/upload/import-preview.tsx` |
| CSV final import | `POST /api/transactions/import` → `src/app/api/transactions/import/route.ts` |
| Dedup logic | `src/lib/dedup.ts` → `buildDuplicateHash` |
| After import fires | → `runRulesAgentInBackground` + `matchInvoicePayments` |
| AI plain-language search | `POST /api/agent/search-transactions` |

### Rules engine

| Task | File |
|---|---|
| Engine core | `src/lib/rules/engine.ts` → `evaluateRules()` |
| Condition evaluation (shared) | `src/lib/rules/evaluate-condition.ts` → `matchesConditions`, `getFieldValue`, `evaluateOperator` |
| Load user rules from DB | `src/lib/rules/user-rules.ts` → `loadUserRules()` |
| Batch categorize at import | `src/lib/rules/categorize-batch.ts` |
| Rules UI | `src/components/rules/rules-manager.tsx` (uses `RuleCard`, `RuleSuggestionsPanel`, `PaymentSuggestionsPanel`) |
| Rule editor (inline + modal) | `src/components/rules/rule-editor.tsx` (uses `ConditionRow`, `OutputRow`, `LivePreview`, `RuleConflictBanner`) |
| Shared rule types + constants | `src/components/rules/rule-types.ts` — `UserRule`, `Payee`, `CategoryGroup`, `userRuleToLike()` |
| Conflict detection (pure) | `src/lib/rules/rule-conflicts.ts` → `detectRuleConflicts()`, `groupConflictsByRule()` |
| AI rules agent (SSE, toolbar) | `src/components/rules/rules-agent.tsx` → `GET /api/agent/rules` |
| AI rules agent route | `src/app/api/agent/rules/route.ts` |
| AI rules tools + validator | `src/lib/agent/rules-tools.ts` — `dispatchRulesTool()`, `loadRulesContext()`, `emit_rule_suggestion()` |
| Background runner (post-import) | `src/lib/agent/run-rules-agent.ts` → `runRulesAgentInBackground()` |
| Diagnostic script | `scripts/run-rules-agent.ts` — run with `pnpm tsx scripts/run-rules-agent.ts <userId>` |
| Suggest rule from row edit | `POST /api/rules/suggest-from-edits` |
| Suggestions CRUD | `GET/POST /api/rules/suggestions`, `PATCH/DELETE /api/rules/suggestions/[id]` |
| Starter rules | `src/lib/rules/seed-rules.ts`, `src/lib/rules/score-starter-rules.ts` |

**AI rules agent — architecture notes:**
- **Single source of truth:** `src/lib/agent/run-rules-agent.ts` exports `runRulesAgent()` (core loop) and `RULES_AGENT_SYSTEM_PROMPT`. The SSE route, background runner, and diagnostic script all call this function — never duplicate the prompt or loop logic elsewhere.
- **Pre-load mode:** all data sections (categories, payees, rules, uncategorised groups, etc.) are fetched in parallel and injected into the user message before the first LLM call. The LLM goes straight to `record_plan` (round 0) → `emit_rule_suggestion` (round 1+). No lazy tool-fetch round.
- **Model:** DeepSeek V4.1 Flash 1017 handles planning, emission, and rejection cleanup.
- **Key behavioural rules enforced by the prompt:**
  - `description contains` is always the primary condition — never `payeeName equals` as the sole condition (it only matches already-tagged transactions, not fresh imports).
  - For sources 2 (no-payee) and 3 (ruleless patterns), `categoryName` must be copied verbatim from the data — never guessed.
  - Suggestions are ordered by transaction count across all sources, not clustered by source type.
- **`emit_rule_suggestion` validator** (`rules-tools.ts`) rejects: (1) rules that would reclassify already-categorised transactions unless every matched transaction already has exactly the target category (project-assignment rules bypass this — they are additive); (2) rules where every non-amount condition uses the `payeeName` field — payee conditions only fire on transactions that already have a payee, so they never match raw bank imports. The rejection messages guide the LLM to self-correct (e.g. switch to `description contains`).
- **Project-tag rules** (assigning `projectName`; legacy stored mirror `workspaceName`) for patterns like Zelle rent payments are intentionally left to manual user creation — the descriptions are too varied to safely infer which property a transfer belongs to.

### Vendor / Work Order / Bill (outbound money flow)

Both CLIENT (freelance) and PROPERTY projects share the same schema. `WorkOrder.jobId` is set for the client path; `WorkOrder.maintenanceRequestId` for the property path — exactly one should be non-null (or both null if created from the global shortcut with no context picked).

| Task | File |
|---|---|
| Vendor list + create | `GET/POST /api/vendors` → `src/app/api/vendors/route.ts` |
| Vendor detail + edit + delete | `GET/PATCH/DELETE /api/vendors/[vendorId]` → `src/app/api/vendors/[vendorId]/route.ts` |
| Vendor document upload | `POST /api/vendors/[vendorId]/documents` → `src/app/api/vendors/[vendorId]/documents/route.ts` |
| Vendor document delete | `DELETE /api/vendors/[vendorId]/documents/[docId]` |
| Work order list + create | `GET/POST /api/projects/[id]/work-orders` |
| Work order update + delete | `PATCH/DELETE /api/projects/[id]/work-orders/[woId]` |
| Bill create (with optional PDF upload) | `POST /api/projects/[id]/work-orders/[woId]/bills` |
| Bill update (status, link transaction) + delete | `PATCH/DELETE /api/projects/[id]/work-orders/[woId]/bills/[billId]` |
| Interactive CRUD panel (orchestrator) | `src/components/projects/work-order-panel.tsx` — used by job detail and maintenance detail |
| Work order CRUD state + API calls | `src/components/projects/hooks/use-work-orders.ts` |
| Expandable work order row (bills, vendor picker, txn linker) | `src/components/projects/work-order-row.tsx` |
| New work order form | `src/components/projects/work-order-new-form.tsx` |
| Inline vendor creation mini-form | `src/components/projects/vendor-create-inline.tsx` |
| Work orders list across all jobs (CLIENT tab) | `src/components/projects/work-order-list.tsx` — read-only table, links each row to the job detail page |
| Global "New work order" modal (3-step: project → context → details) | `src/components/work-orders/new-work-order-modal.tsx` — inline creation for project (step 1) and job (step 2 CLIENT) |
| Global "Intake subcontractor bill" modal (3-step: project → WO → bill) | `src/components/work-orders/intake-bill-modal.tsx` — inline creation for project (step 1) and work order with nested vendor (step 2) |
| Vendor list UI | `src/components/vendors/vendor-list.tsx` |
| Vendor detail UI (docs vault, payment history) | `src/components/vendors/vendor-detail.tsx` |
| UploadThing routers | `vendorDocument`, `billPdf` — both in `src/lib/uploadthing.ts` |
| Status + label constants | `src/types/index.ts` → `WORK_ORDER_STATUS_*`, `BILL_STATUS_*`, `VENDOR_DOCUMENT_TYPE_LABELS` |
| Vendor label (Subcontractor vs Vendor) | `src/lib/terminology.ts` → `getVendorLabel(projectType)` |
| Unlinked transactions (excludes bill-linked) | `GET /api/projects/[id]/unlinked-transactions` |

**Global shortcuts — where the modals surface:**
- Client Hub (`/studio`, `src/components/studio/studio-client.tsx`) — "New work order" (pre-filtered CLIENT) and "Intake bill" in the *Take Action* strip
- Projects page (`/projects`, `src/components/projects/project-list.tsx`) — "New work order" (pre-filtered PROPERTY) and "Intake bill" in the header

**Inline entity creation** — all picker dropdowns across the modals use a `+ New [entity]…` sentinel (`__new__`) that swaps the select for an inline mini-form. Supported in:
- `WorkOrderPanel` — vendor (WO form + expanded panel picker)
- `NewWorkOrderModal` — project (step 1, calls `POST /api/projects`; PROPERTY type requires address), job (step 2 CLIENT, calls `POST /api/projects/[id]/jobs`)
- `IntakeBillModal` — project (step 1), work order with nested vendor creation (step 2, calls `POST /api/projects/[id]/work-orders`)
- `DraftInvoicePickerModal` — client (on success it navigates to `/projects/[slug]/invoices/new` rather than appending to local state)
- Maintenance request creation is intentionally absent — the API requires `unitId`, which is unavailable in modal context.

Newly created entities are appended to the component's local state list — no page reload needed.

**Bill vendor inheritance:** the bill creation form has no vendor picker. The bill always inherits `vendorId` from its parent work order. "Add bill" is blocked (replaced by a prompt) until the work order has a vendor assigned. When creating a bill via `IntakeBillModal`, the work order's vendor is shown read-only in the confirmation strip.

**Bill → Transaction linking** mirrors `InvoicePayment` UX: `WorkOrderPanel` calls `GET /api/projects/[id]/unlinked-transactions`, renders a picker, then `PATCH …/bills/[billId]` with `{ transactionId }`. `Bill.transactionId` is `@unique`.

**Auto-status transitions:**
- Creating a work order with a vendor → status `ASSIGNED` (else `OPEN`)
- Adding the first bill to a work order → status `BILLED`
- Marking all bills on a work order `PAID` → work order status `PAID`

### Invoice lifecycle

| Task | File |
|---|---|
| Create / edit invoice (orchestrator) | `src/components/projects/invoice-editor.tsx` |
| Invoice form state + HITL + page context | `src/components/projects/hooks/use-invoice-form.ts` |
| Line items grid | `src/components/projects/line-items-table.tsx` |
| Meta fields — top (quote badge, warnings, job selector) | `src/components/projects/invoice-form-fields.tsx` → `InvoiceFormFieldsTop` |
| Meta fields — bottom (tax, totals, dates/currency, notes, payment instructions) | `src/components/projects/invoice-form-fields.tsx` → `InvoiceFormFieldsBottom` |
| AI confirm/undo banner | `src/components/projects/ai-confirm-banner.tsx` |
| Invoice detail view (orchestrator) | `src/components/projects/invoice-detail-client.tsx` — download-first layout: hero Download PDF, Draft→Sent→Paid stepper, overflow menu (preview/send/renegotiate/void/delete), `?downloaded=1` → mark-as-sent banner |
| Invoice detail — actions row + stepper + overflow menu | `src/components/projects/invoice-detail-actions.tsx` |
| Invoice detail — line items + payments footer | `src/components/projects/invoice-detail-table.tsx` |
| Invoice detail — payments (record form, link transaction, suggestions, payment info) | `src/components/projects/invoice-payments-section.tsx` |
| Invoice detail — payments table (refund / move) | `src/components/projects/invoice-payments-table.tsx` |
| Invoice detail — renegotiation banners + history | `src/components/projects/invoice-renegotiation-banners.tsx` |
| Invoice list | `src/components/projects/invoice-list.tsx` — row click navigates to detail; inline download stashes pending-mark-sent for drafts |
| CRUD | `GET/POST /api/projects/[id]/invoices` → `route.ts` |
| Single invoice | `GET/PATCH/DELETE /api/projects/[id]/invoices/[invoiceId]` → `route.ts` |
| AI finalize (JSON) | `POST /api/projects/[id]/invoices/ai-finalize` → `route.ts` |
| PDF generate | `GET /api/projects/[id]/invoices/[invoiceId]/pdf` → `src/lib/pdf/invoice-pdf.tsx` |
| Send by email | `POST /api/projects/[id]/invoices/[invoiceId]/send` + `src/components/projects/send-invoice-modal.tsx` |
| Record payment | `POST /api/projects/[id]/invoices/[invoiceId]/payments` |
| Remove/move payment | `DELETE/PATCH /api/projects/[id]/invoices/[invoiceId]/payments/[paymentId]` |
| Renegotiate (void + replace) | `POST /api/projects/[id]/invoices/[invoiceId]/renegotiate` |
| Status logic | `src/lib/invoice-status.ts` |
| Auto-match payments at import | `src/lib/invoice-matching.ts` → `matchInvoicePayments()` (Prisma-wired wrapper); `matchTransactionToInvoices()` (pure logic, unit-tested) |
| Quick-create shortcuts | `src/components/projects/new-invoice-shortcuts.tsx` |
| From-transactions picker (expense → invoice line items) | `src/components/projects/from-transactions-modal.tsx` |
| From-transactions hook (fetch, select, tag-to-project) | `src/components/projects/hooks/use-from-transactions.ts` |
| Invoice number format | `{INITIALS}_{DDMMYYYY}_{SEQ}` — logic in create + renegotiate routes |
| Payment methods display | `src/components/projects/payment-summary.tsx` — renders bank/PayPal/Stripe/custom from `UserPreference.data.paymentMethods` |
| Notes | Stored per-invoice on `Invoice.notes`; detail view + PDF read it from the record. `UserPreference.data.invoiceNotesDefault` pre-fills the editor for new invoices; onBlur saves back. Deep-link: `/settings#invoice-notes-default`. |
| Payment instructions | `UserPreference.data.invoicePaymentNote` — pre-fills editor + shown in detail view and PDF only when non-empty. onBlur saves back. Not stored on `Invoice`. Deep-link: `/settings#payment-instructions`. |
| Key type | `src/types/index.ts` → `Invoice`, `PdfInvoice` |

### Quote pipeline (single-document)

| Task | File |
|---|---|
| Quote generator (sections with margins) | `src/components/projects/quote-generator.tsx` + `src/stores/quote-generator-store.ts` |
| Quote generator — inline item editing | The generate page has two modes controlled by `quoteStatus`: when `DRAFT`, it shows inline editable sections (description/quantity/unit/costRate/unitPrice/tags/isOptional); when SENT/ACCEPTED, it switches to read-only review. "Generate Quote →" / "Regenerate" calls `POST …/regenerate` which saves the current items, rebuilds quote sections, and refreshes to the next mode. |
| Quote detail | `src/components/projects/quote-detail-client.tsx` |
| Quote CRUD | `GET/POST /api/projects/[id]/quotes` |
| Quote actions | `send` (emails PDF; accepts `{ markOnly: true }` to skip email and just flip status to SENT), `accept`, `revise`, `amend`, `create-invoice`, `fulfillment`, `pdf`, `cancel` (SENT/ACCEPTED→REJECTED, blocked if invoices exist), `delete` (DRAFT only), `regenerate` (DRAFT only) — all under `…/quotes/[quoteId]/` |
| Quote PDF | `GET /api/projects/[id]/quotes/[quoteId]/pdf` → `src/lib/pdf/quote-pdf.tsx` |
| Send quote by email | `src/components/projects/send-quote-modal.tsx` |
| Margin rules (settings) | `src/components/settings/margin-rules-editor.tsx` → `GET/POST /api/margin-rules`, `DELETE /api/margin-rules/[id]` |
| Fulfillment bar | `src/components/projects/fulfillment-bar.tsx` → `GET …/fulfillment` (computed at query time) |
| Quote templates — shared schemas | `src/lib/quote-template-schemas.ts` → `TemplateItemSchema`, `TemplateSectionSchema`, `StarterTemplateSchema` |
| Quote templates — schema test | `src/lib/quote-template-schemas.test.ts` |
| Quote templates — list + create | `GET/POST /api/quote-templates` → `src/app/api/quote-templates/route.ts` |
| Quote templates — delete | `DELETE /api/quote-templates/[templateId]` → `src/app/api/quote-templates/[templateId]/route.ts` |
| Quote templates — AI generation (work profile) | `POST/PATCH /api/setup/work-profile` → `src/app/api/setup/work-profile/route.ts` |
| Quote templates — settings editor | `src/components/settings/quote-templates-editor.tsx` |
| Work profile setup page | `src/app/setup/work-profile/page.tsx` + `src/components/setup/work-profile-setup.tsx` |
| Save as template modal | `src/components/projects/save-template-modal.tsx` — wired from `quote-editor.tsx` + `quote-detail-client.tsx`; `sectionsFromQuote()` mapper for detail page |
| Service item picker (library insert) | `src/components/projects/service-item-picker.tsx` — wired from `quote-editor.tsx` section footer |
| Save-to-library hook | `src/components/projects/hooks/use-save-to-library.ts` → bookmark button in `quote-line-items-table.tsx` |

### Receipts / OCR

| Task | File |
|---|---|
| Upload UI | `src/components/receipts/receipt-upload.tsx` |
| Receipts page | `src/components/receipts/receipts-page-client.tsx` |
| Full pipeline (OCR → extract → compress → store) | `POST /api/receipts/upload` → `src/app/api/receipts/upload/route.ts` |
| Mistral OCR | `src/lib/ocr/mistral.ts` |
| Claude extraction | `src/lib/ocr/extract-receipt.ts` |
| Image compression | `src/lib/ocr/compress-image.ts` |
| CRUD | `GET /api/receipts`, `PATCH/DELETE /api/receipts/[id]` |
| Retry failed | `POST /api/receipts/[id]/retry` |
| Suggest transaction links | `POST /api/receipts/[id]/suggest-transactions` |
| Receipt ↔ transaction link | `src/lib/receipt-matching.ts` |
| Key type | `src/types/index.ts` → `Receipt`, `ExtractedReceiptData` |

### Omni AI Agent

Single agent at `POST /api/agent/omni` replaces the old multi-agent stack. No domain classifier; one flat tool inventory covering finance, property, and studio data. Context-aware: receives the current page and active entity on every request.

**Entry points**

| Task | File |
|---|---|
| Omni route (SSE) | `POST /api/agent/omni` → `src/app/api/agent/omni/route.ts` |
| Agent runner | `src/lib/agent/omni-agent.ts` → `runOmniAgent()` |
| Tool aggregator | `src/lib/agent/omni-tools.ts` → `getOmniTools()`, `dispatchOmniTool()` |
| Finance tools | `src/lib/agent/finance-tools.ts` → `FINANCE_TOOLS`, `dispatchTool()` |
| Property tools | `src/lib/agent/property-tools.ts` → `PROPERTY_TOOLS`, `dispatchPropertyTool()` |
| Studio tools | `src/lib/agent/studio-tools.ts` → `STUDIO_TOOLS`, `dispatchStudioTool()` |
| Reusable tool loop | `src/lib/agent/tool-loop.ts` → `runToolLoop()` |
| Conversation history format | `src/lib/agent/format-history.ts` → `formatHistory()` |
| System prompt builder | `src/lib/agent/prompts/omni.ts` → `buildOmniSystemPrompt()` |
| Usage tracking | `src/lib/agent/usage.ts` → `recordAgentUsage()`, `checkDailyBudget()` |
| Agent + SSE types | `src/lib/agent/types.ts` → `ConversationTurn`, `SseEvent` |
| Editor action + page context types | `src/lib/agent/page-context.ts` → `EditorAction`, `SerializablePageContext` |
| Chat UI | `src/components/dashboard/agent-qa.tsx` |
| Chat overlay (global pill) | `src/components/chat/chat-overlay.tsx` |
| Client state (session + turns) | `src/stores/chat-store.ts` → `addTurn(role, content)`, `openWithMessage()` |
| Dashboard analyze (separate flow) | `POST /api/agent/analyze` → `src/app/api/agent/analyze/route.ts` |
| NL transaction search | `POST /api/agent/search-transactions` |

**Snapshot cache** — avoids rebuilding the user's financial snapshot on every request

- `omni-agent.ts` caches snapshots per `userId` with a 60-second TTL
- `invalidateSnapshotCache(userId)` — call after data mutations (import, categorise, etc.) to force a fresh snapshot on the next agent request

**Budget gate** — per-user daily token cap

- `checkDailyBudget(userId)` queries `AgentUsage` for the last 24h; returns `{ ok, used, cap }`
- `recordAgentUsage()` fires after every agent run — never blocks the response on failure
- Cap controlled by `AGENT_DAILY_TOKEN_CAP` env var (default 500,000 tokens)
- When exceeded, the omni route returns a friendly 429-style error instead of calling the LLM

**Site capability map** — keeps the agent aware of every page in the app

| Task | File |
|---|---|
| Type definition | `src/lib/agent/site-capabilities-types.ts` → `PageCapability` |
| Loader + search | `src/lib/agent/site-capabilities-loader.ts` → `findCapability()`, `searchCapabilities()`, `capabilityIndexSummary()` |
| Generated manifest | `src/lib/agent/site-capabilities.generated.ts` — do not edit; run `pnpm run build:capabilities` |
| Build script | `scripts/build-site-capabilities.ts` — globs `page.capabilities.ts` sidecars, validates, writes manifest; `--check` exits non-zero if any page.tsx is missing a sidecar |
| Per-page sidecars | `src/app/**/page.capabilities.ts` — one per `page.tsx`; defines route, purpose, jobsToBeDone, deepLinks, editorContext |

**Page context** — passes current page/entity state to the agent on every request

| Task | File |
|---|---|
| Zustand store | `src/stores/page-context-store.ts` → `usePageContextStore`, `setContext()` |
| Hook (page registers itself) | `src/components/chat/page-context-provider.tsx` → `usePageContext(partial)` |
| Editor pages register | call `usePageContext({ entityType, entityId, entityName, snapshot, dispatch })` inside the editor component; `dispatch` stays client-only, never serialized. Registered editors: `invoice-editor.tsx` (editorContext `invoice`), `quote-generator.tsx` (editorContext `quote`) |
| HITL confirm hook | `src/hooks/use-pending-ai-changes.ts` → `usePendingAiChanges<T>()` — all editor write paths must use this. Returns `pendingFields`, `hasPendingChanges`, `markPending(field, snapshot)`, `confirm()`, `undo(apply)`. See CLAUDE.md for the full pattern. |

**Rules agent** (separate, subordinate to omni)

| Task | File |
|---|---|
| Rules agent core | `src/lib/agent/run-rules-agent.ts` → `runRulesAgent()`, `runRulesAgentInBackground()` |
| Rules agent SSE route | `GET /api/agent/rules` → `src/app/api/agent/rules/route.ts` |
| Rules tools + suggestion validator | `src/lib/agent/rules-tools.ts` |
| Diagnostic script | `scripts/run-rules-agent.ts` — `pnpm tsx scripts/run-rules-agent.ts <userId>` |

### LLM primitives

| Function | Location | Use |
|---|---|---|
| `openrouterChat()` | `src/lib/llm/openrouter.ts` | Simple text completion, default `deepseek/deepseek-v4.1-flash-1017` |
| `openrouterWithTools()` | `src/lib/llm/openrouter.ts` | Tool-calling loop, streams to avoid timeout, retries 2× (2s/4s backoff), 90s abort; returns `usage: { inputTokens, outputTokens }` via `stream_options: { include_usage: true }` |
| `openrouterStream()` | `src/lib/llm/openrouter.ts` | Streaming without tools, calls `onToken(chunk)`, returns full text |
| `Usage` type | `src/lib/llm/openrouter.ts` | `{ inputTokens: number, outputTokens: number }` — used by tool loop for cost tracking |

### SSE event pattern (all streaming routes)

All SSE routes emit over `text/event-stream`. The `agent/omni` route emits all event types; `agent/rules` emits the base four only.

| Event | Payload | Notes |
|---|---|---|
| `session` | `{ sessionId, turnCount }` | First event; omni only |
| `status` | `{ message }` | Italic status text |
| `token` | `{ text }` | Full streamed text so far — client sets, not appends |
| `answer` | `{ answer }` | Final complete text |
| `done` | `{}` | Stream end |
| `error` | `{ error }` | Show error |
| `action` | `{ target, action }` | **Omni only** — editor action dispatched client-side via `pageContext.dispatch`. `target`: `invoice` (set_line_items, set_tax, set_due_date, set_notes, set_currency), `quote` (set_sections, set_title, set_item_prices, set_notes, set_currency, set_quote_terms, set_valid_until) |
| `link` | `{ route, anchor?, label, reason }` | **Omni only** — deep-link card rendered inline in chat |

Routes: `POST /api/agent/omni` (all events), `GET /api/agent/rules` (status/token/answer/done/error only)

### Bank import (agent)

Fetch from bank is an attended Chase/N26 browser workflow. The user signs in and completes 2FA every session; the worker replays the user's saved semantic export flow when available, then hands the captured file to the existing upload review/import pipeline.

| Task | File |
|---|---|
| Entry points and resume banner | `/upload`, `/bank-accounts` → `src/components/bank-import/` |
| Account/range/session wizard and trace download | `src/components/bank-import/` |
| Upload pipeline handoff | `src/components/upload/hooks/use-bank-import-handoff.ts`, `src/components/upload/hooks/use-ingest-files.ts` |
| Bank-import API routes | `src/app/api/bank-import/` |
| Durable session/trace/artifact data | `src/lib/bank-import/sessions.ts`, `authz.ts`; `BankImportSession`, `BankImportEvent`, `BankImportCommand`, `BankImportArtifact` |
| Browser profiles and saved export flow | `BankBrowserProfile`, `BankImportPlaybook` (semantic, scoped per user and bank) |
| Browser provider and safe navigation | `src/lib/bank-import/browser-use-client.ts`, `src/worker/` |
| Fake bank and local E2E | `scripts/fake-bank/server.ts`, `scripts/bank-import-e2e.ts` |
| Worker deployment configuration | `Dockerfile.worker`, `fly.worker.toml` |
| Existing review/import pipeline | `/upload` → `POST /api/upload` → `POST /api/transactions/import` |

Legacy `BankPlaybook`, `EncryptedCredential` and `SyncJob` Prisma models remain deprecated for now; the old Manual Sync code no longer uses them.

### Background jobs (DB-backed queue)

Post-import work (rules agent, invoice matching, receipt matching) is enqueued as `BackgroundJob` rows and drained both in-process (best-effort) and via a cron endpoint. Survives Fly.io machine suspension.

| Task | File |
|---|---|
| Job enqueue + drain + runner | `src/lib/background-jobs.ts` → `enqueueJob()`, `drainPendingJobs()`, `getRecentJobs()` |
| Import route (enqueues jobs) | `POST /api/transactions/import` → `src/app/api/transactions/import/route.ts` |
| Drain endpoint (cron) | `POST /api/internal/drain-jobs` → `src/app/api/internal/drain-jobs/route.ts` |
| Status polling | `GET /api/jobs/recent` → `src/app/api/jobs/recent/route.ts` |
| GitHub Actions cron | `.github/workflows/drain-jobs.yml` — every 10 minutes |
| Import UI (job status) | `src/components/upload/upload-page-client.tsx` — polls jobs on completion dialog |

### Property management

| Task | File |
|---|---|
| Portfolio dashboard | `src/components/portfolio/portfolio-client.tsx` |
| Portfolio page (server, SQL KPIs + summaries) | `src/app/portfolio/page.tsx` |
| SQL KPI aggregation + unit summaries | `src/lib/studio-kpis.ts` → `fetchPortfolioKpis`, `fetchUnitSummaries` |
| Lazy-load unit detail API | `GET /api/portfolio/units/[unitId]` |
| Unit board | `src/components/projects/unit-board.tsx` |
| Unit detail (lease/ledger/maintenance/messages tabs) | `src/components/projects/unit-detail-client.tsx` |
| Lease form | `src/components/projects/lease-form.tsx` |
| Lease PDF | `src/lib/pdf/lease-contract-pdf.tsx` |
| Lease contract send/sign | `POST …/leases/[leaseId]/contract/send`, `GET /api/public/lease-pdf/[token]`, `POST /api/public/lease-sign` |
| Tenant detail | `src/components/projects/tenant-detail-client.tsx` |
| Tenant invite (portal) | `POST /api/projects/[id]/tenants/[tenantId]/invite` |
| Rent roll / payment tracking | `src/lib/agent/property-tools.ts` → `get_rent_roll`, `get_tenant_balance` |
| Rent generation | `POST /api/rent/generate` |
| Maintenance board (kanban, cards link to detail) | `src/components/projects/maintenance-board.tsx` |
| Maintenance request detail (+ WorkOrderPanel) | `src/app/projects/[slug]/maintenance/[requestId]/page.tsx` |
| Maintenance CRUD | `GET/POST /api/projects/[id]/maintenance`, `PATCH/DELETE …/[requestId]` |
| Messages | `src/components/projects/messages-inbox.tsx` + `message-thread.tsx` |
| Listings (rental ads) | `src/components/projects/listings-client.tsx` |
| Public listing page | `src/components/public/listing-page-client.tsx` |
| Rental application form | `src/components/public/application-form-client.tsx` |
| Application submission | `POST /api/public/applications` |
| Applicant pipeline | `src/components/projects/applicant-pipeline.tsx` |
| Applicant detail | `src/components/projects/applicant-detail.tsx` |
| Convert applicant → tenant | `POST /api/projects/[id]/applicants/[applicantId]/convert` |
| Document request (manager) | `POST /api/projects/[id]/applicants/[applicantId]/request-docs` |
| Document upload (applicant) | `GET/POST /api/public/docs` → `src/components/public/doc-upload-client.tsx` |
| Tenant portal | `src/app/portal/` pages + `src/components/portal/` |

### Dashboard / widgets

| Task | File |
|---|---|
| Dashboard layout | `src/components/dashboard/dashboard-client.tsx` |
| Dashboard header (currency picker) | `src/components/dashboard/dashboard-header.tsx` |
| KPI bar | `src/components/widgets/KpiBar.tsx` → `GET /api/widgets/kpi` |
| Dashboard charts (shared filters) | `src/components/widgets/DashboardChartsWidget.tsx` |
| Cashflow chart | `src/components/widgets/CashflowWidget.tsx` → `GET /api/widgets/cashflow` |
| Net worth | `src/components/widgets/NetWorthWidget.tsx` → `GET /api/widgets/networth` |
| Expenses by category | `src/components/widgets/ExpensesByCategoryWidget.tsx` → `POST /api/widgets/data` |
| Expenses breakdown | `src/components/widgets/ExpensesByDonutWidget.tsx` → `POST /api/widgets/data` |
| Generic widget data | `GET/POST /api/widgets/data` |
| Widget data pipeline | `src/lib/widgets/data-fetcher.ts` → `data-transformer.ts` |
| Chart routing | `src/components/widgets/charts/ChartRouter.tsx` |
| Date range picker | `src/components/widgets/RelativeDateRangePicker.tsx` |
| Colors | `src/lib/widgets/colors.ts` |
| FX conversion | `src/lib/fx.ts` → `getRate()`, `convertAmounts()` |
| FX seed script | `scripts/seed-fx-rates.ts` |
| FX refresh | `POST /api/fx-rates/refresh` |
| Pivot table page + state | `src/components/pivot/pivot-page-client.tsx` + `src/lib/pivot/engine.ts` |
| Pivot toolbar (view mode, subtotals, grand totals, no decimals, presets, export) | `src/components/pivot/pivot-toolbar.tsx` |
| Pivot field bar (field groups as columns, drop zones, **aggregation dropdown**, sort) | `src/components/pivot/pivot-field-bar.tsx` |
| Pivot table renderer (tabular/outline, collapsible groups, sticky cols auto-fit) | `src/components/pivot/pivot-table.tsx` |

### Client Hub (`/studio`)

| Task | File |
|---|---|
| Page (server, SQL KPIs + summaries) | `src/app/studio/page.tsx` |
| SQL KPI aggregation + lazy-load detail | `src/lib/studio-kpis.ts` |
| Lazy-load card detail API | `GET /api/studio/clients/[clientProfileId]` |
| Client component (orchestrator) | `src/components/studio/studio-client.tsx` |
| Top section (KPIs, take-action, notices, recent activity) | `src/components/studio/studio-top-section.tsx` |
| Client card (collapsed/expanded) | `src/components/studio/client-card.tsx` |
| Client cards section (search, filter, list) | `src/components/studio/client-cards-section.tsx` |
| Shared types + helpers (fmt, getDisplayStatus, deriveRecentActivity) | `src/components/studio/studio-shared.ts` |
| Status badges + KPI cards | `src/components/studio/studio-badges.tsx` |
| Draft invoice client picker | `src/components/studio/draft-invoice-picker-modal.tsx` — selects/creates a client, then navigates to /projects/[slug]/invoices/new |
| Action modals | `src/components/studio/studio-action-modals.tsx` |
| Mark sent modal | `src/components/studio/mark-sent-modal.tsx` |

**Take notice — filter behaviour:** clicking a notice filters the client card list in-place, expands all matching cards, and triggers a lazy detail fetch for each matched client via the `useEffect` in `studio-client.tsx` (same pattern as KPI bar filters). `clientFilter` state accepts `'outstanding' | 'overdue' | 'unsent' | 'collected' | 'awaiting-quotes' | 'uninvoiced-quotes'`. All filter evaluation uses the shared `clientMatchesFilter` predicate in `studio-shared.ts`. Notices that are informational-only (payment matches, recent payments) have no `onClick`. Clicking an invoice row in a client card navigates directly to the invoice detail page — there is no preview modal. "Draft invoice" actions navigate to the client's new-invoice page; the Take Action entry first asks which client via `DraftInvoicePickerModal`.

**Filtered card appearance:** when `clientFilter` is active, card headers collapse to client name + chevron only (stat columns hidden). The expanded body shows only the items relevant to the active filter: `overdue` → overdue invoices; `unsent` → draft invoices; `outstanding` → sent/partial invoices only (overdue excluded); `collected` → paid invoices within the past 30 days (matching the KPI label); `awaiting-quotes` → sent quotes filtered via `flatQuotes` through the shared `clientMatchesFilter` predicate in `studio-shared.ts`; `uninvoiced-quotes` → accepted quotes without an invoice, also via `clientMatchesFilter`. Section labels ("Invoices", "Accepted quotes") are also hidden in filter mode.

**Outstanding vs Overdue — mutually exclusive amounts:** `outstanding` covers SENT + PARTIAL invoices only; `overdue` covers OVERDUE invoices only. An overdue invoice's amount never appears in the Outstanding KPI, client card Outstanding column, or outstanding filter — only in Overdue. Both KPI totals and per-client card figures are derived from invoice statuses client-side, not from the server-computed `client.outstanding` field (which includes overdue).

**Lazy-load pattern:** initial page load fetches lightweight summaries only (card headers + derived status in SQL). Expanded card detail (invoices with line items, quotes, jobs) is fetched on demand via `GET /api/studio/clients/[clientProfileId]`. Lightweight invoices (`flatInvoices`) and quotes (`flatQuotes`) are passed as props for notices, pipeline strip, and recent activity — pre-computed in SQL without line items.

### Onboarding

First-time user flow. `/dashboard` guards `UserPreference.businessType`; if unset it redirects to `/categories`. After the user picks a type, the flow diverges:
- **Freelance** → `/setup/work-profile` → Client Hub → `/projects/new?type=CLIENT`
- **Property** → `/portfolio?onboarding=1` → banner prompts "Add property" → `/projects/new?type=PROPERTY`
- **Personal** → `/bank-accounts?onboarding=1` → `/accounts/new?onboarding=1` → `/upload?onboarding=1`

The onboarding wizard uses `?onboarding=1` query params on existing pages rather than a dedicated `/onboarding` route.

| Task | File |
|---|---|
| Business type picker (first step) | `src/components/categories/business-type-picker.tsx` |
| Overhead explainer modal (after business-type selection) | `src/components/onboarding/overhead-explainer-modal.tsx` |
| Category management page | `src/app/categories/page.tsx` → `src/components/categories/category-manager.tsx` |
| Save business type + seed categories | `POST /api/setup/business-type` → `src/app/api/setup/business-type/route.ts` |
| Reset categories / business type | `POST /api/setup/reset-categories` → `src/app/api/setup/reset-categories/route.ts` |
| Onboarding banner (reused across pages) | `src/components/onboarding/onboarding-banner.tsx` |
| Accounts onboarding step | `src/app/accounts/new/page.tsx` |
| Upload onboarding step | `src/app/upload/page.tsx` |
| Studio onboarding step (freelance) | `src/app/studio/page.tsx` |
| Portfolio onboarding step (property) | `src/app/portfolio/page.tsx` |
| Bank accounts onboarding step | `src/app/bank-accounts/page.tsx` |
| Preference tracking | `UserPreference.data.onboardingStep` / typed `UserPreference.businessType` |
| Business setup and built-in assignment destinations | `src/lib/setup/business-type.ts` → `src/lib/setup/assignment-destinations.ts` |
| Assignment eligibility and labels | `src/lib/assignments.ts`, `src/lib/business-type.ts`, `src/lib/terminology.ts` |
| Upload assignment preview and commit | `src/app/api/upload/route.ts`, `src/components/upload/preview-table.tsx`, `src/app/api/transactions/import/route.ts`, `src/lib/dedup.ts` |
| Stage B target and acceptance cases | [Assignment experience](docs/proposals/assignment-experience.md) · [Stage B execution order](docs/proposals/sdd-mcp-first-hitl-assistant.md#92-sequential-build-checklist) |

---

### Stage C — review extensions (flags in `src/lib/domain/review-pilot.ts`)

| Task | File |
|---|---|
| Flags | `src/lib/domain/review-pilot.ts` — `reviewPilotEnabled` (kill switch), `broadBatchEnabled` (C5), `freelancerEnabled` (C3), `spendingFxEnabled` (C4) |
| Route helper | `src/app/api/reviews/review-route.ts` — `reviewAction(bodySchema, action, extra?)` |
| Assignment batches (C5a) | `src/lib/domain/broad-batch.ts` → `POST /api/reviews/[id]/assignment-batch/{preview,commit}` · UI `src/components/review/assignment-batch-dialog.tsx` |
| Category batches (C5b) | `src/lib/domain/category-batch.ts` → `/category-batch/{preview,commit}` (pilot-only gate; property/freelance may add `projectId`, applied and reversed atomically) · UI `category-group-drawer.tsx` |
| Tax-close bridge (C5c) | `src/lib/domain/tax-close-bridge.ts` (domain-only, unwired) |
| Invoice follow-up (C3) | `src/lib/domain/invoice-followup.ts` → `POST /api/reviews/[id]/invoice-followup/{preview,draft}` · `GET .../invoices` · UI `invoice-followup-drawer.tsx` (draft-only, no send) |
| Spending & FX (C4) | `src/lib/domain/spending-summary.ts` → `POST /api/reviews/[id]/spending/preview` · UI `spending-fx-panel.tsx` + `hooks/use-spending-fx.ts` (explicit FX only, missing rate → nulls) |
| Review detail | `src/lib/domain/review-service.ts` `reviewDetail()` · schemas `src/lib/domain/review-schemas.ts` (`ReviewDetailSchema.features`) · workspace `src/components/review/review-workspace.tsx` |
| Rollout record | `docs/stage-c.md` · flag audit `docs/feature-flags.md` |

---

## Shared UI primitives

| Component | File | Notes |
|---|---|---|
| PortalDropdown (createPortal + position:fixed) | `src/components/ui/portal-dropdown.tsx` | For dropdowns inside overflow containers; exports `useAnchorRect`; stamps `data-portal-dropdown` |
| Outside-click hook | `src/hooks/use-outside-click.ts` | Use with `ignoreSelector: '[data-portal-dropdown]'` |
| Pending AI changes hook (HITL) | `src/hooks/use-pending-ai-changes.ts` | For AI write confirm/undo pattern |
| Page breadcrumb | `src/components/layout/page-breadcrumb.tsx` | Server component; accepts `{ label, href? }[]` props; renders `ChevronRight` separators. No hooks. |
| Sidebar | `src/components/layout/sidebar.tsx` → `sidebar-client.tsx` | Server wrapper resolves auth, typed business type and feature flags before render; client component receives the final IA as props, with no post-hydration preferences fetch. |
| Project page shell | `src/components/layout/project-page-shell.tsx` | Wraps `Sidebar + Header(breadcrumb) + ProjectDetailHeader + ProjectSubNav + children`. All project pages should use this instead of inline layout boilerplate.; Accepts optional `contentWidth` ('md'|'lg') to constrain the content column — prefer over ad-hoc max-w wrappers. |
| Page shell (non-project) | `src/components/layout/page-shell.tsx` | Simpler shell for non-project nested pages (e.g. vendor detail). Wraps `Sidebar + Header(breadcrumb) + children`.; Accepts optional `contentWidth` ('md'|'lg') to constrain the content column — prefer over ad-hoc max-w wrappers. |
| Header | `src/components/layout/header.tsx` | Accepts `title?: string` or `children?: ReactNode`. Pass `<PageBreadcrumb>` as children for nested pages; use `title` for top-level pages. |

---

## Cross-cutting concerns

### Auth + middleware

| Concern | Location |
|---|---|
| Route protection | `src/middleware.ts` (Clerk) |
| Extract userId in routes | `auth()` from `@clerk/nextjs/server` — or use `authedRoute` from `src/lib/api-handler.ts` |
| Ownership lookups | `src/lib/authz.ts` — `requireProject`, `requireInvoice`, `requireQuote`, `requireVendor` |
| Portal auth (tenant) | `src/lib/portal-auth.ts` |

### API response shape

All routes use helpers from `src/lib/api-response.ts`:
- `ok(data)`, `created(data)`, `badRequest(msg)`, `unauthorized()`, `notFound()`, `serverError(msg)`
- Shape: `{ data, error, meta? }`

### DB access

| Concern | Location |
|---|---|
| Prisma client singleton | `src/lib/prisma.ts` |
| Import path | `import { PrismaClient } from '@/generated/prisma/client'` — NOT `@/generated/prisma` |
| Adapter | `PrismaNeon` (WebSocket) — supports `$transaction`; never use `PrismaNeonHttp` |
| Ad-hoc CLI queries | `node` + `@neondatabase/serverless` — see CLAUDE.md |

### User preferences

| Concern | Location |
|---|---|
| Type definition | `src/types/preferences.ts` → `UserPreferenceData`, `InvoiceDefaults` |
| Read pattern | `parsePreferences(raw)` — never inline cast |
| Write pattern | `POST /api/preferences` (shallow merge) |
| Known keys | `businessName`, `yourName`, `fromEmail`, `fromPhone`, `fromAddress`, `fromVatNumber`, `fromWebsite`, `paymentMethods`, `invoicePaymentNote`, `invoiceNotesDefault`, `invoiceDefaults`, `lastRulesAgentRun`, `dashboardCurrency` |

### Shared types

| Type | File |
|---|---|
| Core domain types (Invoice, Quote, etc.) | `src/types/index.ts` |
| Widget types | `src/types/widgets.ts` |
| Preferences | `src/types/preferences.ts` |
| Application form data | `src/types/application-data.ts` |

### Client state (Zustand stores)

| Store | File | Holds |
|---|---|---|
| CSV import flow | `src/stores/upload-store.ts` | Multi-step upload state |
| Chat / AI overlay | `src/stores/chat-store.ts` | `sessionId`, `turns`, `addTurn(role, content)`, `openWithMessage()` |
| Page context (AI) | `src/stores/page-context-store.ts` | Current page pathname, entity, snapshot, editor dispatch callback |
| Quote generator | `src/stores/quote-generator-store.ts` | Margins, grouping, scope edits, optional toggles |

### Email

| Concern | Location |
|---|---|
| Email utility | `src/lib/email.ts` |
| Provider | Resend (`RESEND_API_KEY`, `RESEND_FROM`) — silently skipped if absent |

### PDF generation

| Document | File |
|---|---|
| Invoice | `src/lib/pdf/invoice-pdf.tsx` → `generateInvoicePdf()` |
| Quote | `src/lib/pdf/quote-pdf.tsx` |
| Lease contract | `src/lib/pdf/lease-contract-pdf.tsx` |

### Uploadthing (file storage)

| Concern | Location |
|---|---|
| Route handler | `src/app/api/uploadthing/route.ts` |
| Server config | `src/lib/uploadthing.ts` → `applicantDocUploader`, `adHocDocUploader`, `receiptThumbnail`, `vendorDocument`, `billPdf` |
| Client helpers | `src/lib/uploadthing-client.ts` → `useUploadThing`, `uploadFiles` |
| Max file size | Must be power-of-2 string: `"16MB"` not `"10MB"` |

### Document tokens (HMAC)

| Concern | Location |
|---|---|
| Generate / verify | `src/lib/doc-token.ts` → `generateDocToken()`, `verifyDocToken()` |
| Doc types registry | `src/lib/doc-types.ts` → `DOC_TYPES`, `docTypeLabel()` |
| Tokens are single-use | Nulled after upload; second attempt returns 400 |

### Utility / misc

| Utility | File |
|---|---|
| API response helpers | `src/lib/api-response.ts` |
| API route wrapper | `src/lib/api-handler.ts` → `authedRoute()` |
| Ownership lookups | `src/lib/authz.ts` → `requireProject`, `requireInvoice`, `requireQuote`, `requireVendor`, etc. |
| Project naming guard (SDD 4.3) | `node scripts/check-project-naming.mjs` — fails on reintroduced `Workspace`/`workspaceId` canonical naming |
| NotFoundError | `src/lib/not-found-error.ts` |
| Slug generation | `src/lib/slug.ts` |
| Listing slug | `src/lib/listing-slug.ts` |
| Terminology (CLIENT vs PROPERTY labels) | `src/lib/terminology.ts` |
| Rate limiting | `src/lib/rate-limit.ts` |
| General utils (cn, etc.) | `src/lib/utils.ts` |

### Money module (Decimal arithmetic)

| Function | Purpose |
|---|---|
| `money(v)` | Wrap any value into a `Decimal` (default 0) |
| `sum(items)` | Sum an array of values |
| `lineTotal(qty, unitPrice)` | `qty × unitPrice`, 2 decimal places |
| `gte`, `gt`, `lte`, `lt`, `eq` | Decimal comparisons |
| `add`, `sub`, `mul`, `div` | Decimal arithmetic (mul/div round to 2 places) |
| `abs` | Absolute value |
| `toCents(m)` | Convert to integer cents (rounded) |
| `toDisplay(m)` | **Serialization boundary only** — Decimal → number for client |
| `isClose(a, b)` | Absolute difference ≤ `MATCH_TOLERANCE` (0.01) |
| `fmtMoney(m)` | Fixed-2 string for display/messages |
| `computeInvoiceTotals(invoice)` | Returns `{ total, paid, balance }` — excludes forgiven line items and voided payments |

### Testing (Vitest)

| Concern | Location |
|---|---|
| Config | `vitest.config.ts` — `@/` path alias, node environment |
| Test files | `src/**/*.test.ts` — colocated with module under test |
| Run | `pnpm test` (single run), `pnpm test:watch` (watch mode) |
| CI | `.github/workflows/ci.yml` — `pnpm lint && pnpm test && pnpm build` on PRs |
| Coverage | `@vitest/coverage-v8` — `pnpm test` runs with default config |

---

## Key data flow chains

### "Add a field to invoice PDFs"
`src/types/index.ts` (PdfInvoice type) → `src/app/api/projects/[id]/invoices/[invoiceId]/pdf/route.ts` (builds PdfInvoice from DB) → `src/lib/pdf/invoice-pdf.tsx` (renders)
Sender details come from `UserPreference.data` via `parsePreferences()`

### "Change how transactions are categorised at import"
`src/app/api/transactions/import/route.ts` → `src/lib/rules/categorize-batch.ts` → `src/lib/rules/user-rules.ts` (loads rules) → `src/lib/rules/engine.ts` (evaluates) → `src/lib/rules/evaluate-condition.ts` (condition check)

### "Change quote generation logic"
`POST /api/projects/[id]/quotes` → `src/app/api/projects/[id]/quotes/route.ts` → reads `Estimate` + `EstimateItem` + `MarginRule` from DB → creates `Quote` + `QuoteSection` + `QuoteLineItem`
UI: `src/components/projects/quote-generator.tsx` + `src/stores/quote-generator-store.ts`

### "Change the AI rules suggestions"
Edit `src/lib/agent/run-rules-agent.ts` — this is the single source of truth for `RULES_AGENT_SYSTEM_PROMPT` and `runRulesAgent()`.
`GET /api/agent/rules` → `src/app/api/agent/rules/route.ts` (SSE wrapper only, ~75 lines) → calls `runRulesAgent()`
Background path: `runRulesAgentInBackground()` in the same file, also calls `runRulesAgent()`
To test locally: `pnpm tsx scripts/run-rules-agent.ts <userId>` — runs the exact production code path, prints plan + suggestions to stdout.

### "Change what the omni AI can query"
Add a tool definition + dispatch case to the relevant tools file (`finance-tools.ts`, `property-tools.ts`, or `studio-tools.ts`). It is automatically included by `src/lib/agent/omni-tools.ts` via the `READ_TOOLS` spread — no other wiring needed.

### "Add a new user preference key"
1. `src/types/preferences.ts` → add to `UserPreferenceData` interface
2. Write via `POST /api/preferences` or dedicated route using `{ ...parsePreferences(existing?.data), newKey: value } as never`
3. Read via `parsePreferences(prefs?.data).newKey`

### "Add a new dashboard KPI widget"
`src/app/api/widgets/` (new route) → `src/components/widgets/` (new component) → `src/components/dashboard/dashboard-client.tsx` (wire in) → add FX conversion via `convertAmounts()` from `src/lib/fx.ts`

---

## Stack

Next.js App Router (`output: "standalone"`), TypeScript, PostgreSQL (Neon) + Prisma 7 (`@prisma/adapter-neon` WebSocket), Clerk auth, Tailwind CSS 4, shadcn/ui (base-nova), Zustand, Recharts, date-fns, decimal.js.

Hosting: Fly.io `fra` region (matches Neon EU Central 1). VM suspends ~5 min idle, resumes ~300ms.

---

## Data Model

All user data isolated by Clerk `userId`. Key Prisma models:

| Model | Notes |
|---|---|
| `Account` | Bank accounts/cards; belongs to `InstitutionSchema` |
| `Transaction` | `amount` signed (negative=expense); dedup via SHA-256 `duplicateHash(accountId,date,amount,description)`; `rawData` keeps original CSV |
| `Category` / `CategoryGroup` | Hierarchical; groups carry `scheduleRef` (internal, drives category seeding per business type — never surfaced in UI), `taxType` |
| `Payee` | Unique per `(userId,name)`; has `defaultCategoryId` |
| `CategorizationRule` | `conditions` JSON `{all?,any?}`; `priority` 1–99 (lower=first); sets category/payee/project/notes/tags |
| `RuleSuggestion` | AI candidates; `PENDING\|ACCEPTED\|IGNORED`; `projectId` FK, `workspaceName` legacy stored mirror denormalised |
| `ImportBatch` | CSV import sessions; `skippedCount` for duplicates |
| `InstitutionSchema` | Global CSV mapping templates; `csvMapping` JSON |
| `Project` | `ProjectType`: `CLIENT\|PROPERTY\|OTHER`; accounting role `ProjectAccountingRole` (DB enum `"WorkspaceAccountingRole"`) |
| `Job` | Sub-unit of CLIENT project; `status` enum `ACTIVE\|COMPLETED\|CANCELLED` (no `isActive`); `billingType`/`defaultRate` override `ClientProfile` |
| `ClientProfile` | Contact linked to project; `email`, `contactName` |
| `Quote` | Client-facing; `status` `DRAFT\|SENT\|ACCEPTED\|REJECTED\|SUPERSEDED\|AMENDED`; `overrides` JSON preserves human decisions; `quoteNumber` = `QTE-XXXX` |
| `QuoteSection` / `QuoteLineItem` | Sections hold line items with `costRate`, `unitPrice`, `quantity`, `qtyUnit`, `tags`, `isOptional`. `costRate` and `tags` are internal-only (never client-visible). `sourceItemIds` tracks collapsed items; `costBasis`/`marginPercent` internal-only. |
| `MarginRule` | Default margin per tag; `@@unique([userId,tag])` |
| `Invoice` | `status` `DRAFT\|SENT\|PARTIAL\|OVERDUE\|PAID\|VOID`; `replacesInvoiceId` for renegotiation chain; `quoteId` optional |
| `InvoiceLineItem` | `isTaxLine: true` marks tax lines |
| `InvoicePayment` | `transactionId` `@unique`; auto-updates invoice status to `PARTIAL`/`PAID` |
| `InvoicePaymentSuggestion` | `HIGH\|MEDIUM` confidence; HIGH auto-applied at import |
| `UserPreference` | One row/user; `data` JSON — read via `parsePreferences()` from `src/types/preferences.ts` |
| `FxRate` | Monthly EUR-base rates; `(month,base,quote)` unique; carry-forward if missing |
| `BankImportSession` / `BankImportEvent` / `BankImportCommand` / `BankImportArtifact` | Attended bank import state, user timeline, sanitized QA traces, commands, and captured files |
| `BankBrowserProfile` / `BankImportPlaybook` | Trusted-device browser profile and per-user/per-bank semantic export route |
| `BankPlaybook` / `EncryptedCredential` / `SyncJob` | Deprecated legacy Manual Sync tables; retained but no longer read or written by application code |
| `Listing` | `requiredDocs Json @default("[]")` — doc-type keys applicants must upload |
| `ApplicantDocument` | `status` `requested\|uploaded`; `uploadToken` HMAC-signed, single-use, 7-day TTL |
| `Receipt` | `status` `PROCESSING\|COMPLETED\|FAILED`; `ocrMarkdown` + `extractedData` JSON; `originalHash` SHA-256 (original discarded) |
| `Vendor` | User-scoped (not project-scoped); shared across all projects; `taxId` for 1099 tracking |
| `VendorDocument` | W9, INSURANCE_CERT, CONTRACT, OTHER; `expiresAt` for insurance cert expiry badge |
| `WorkOrder` | Polymorphic: either `jobId` (CLIENT path) or `maintenanceRequestId` (PROPERTY path); `projectId` FK for easy queries; `vendorId` nullable until assigned |
| `Bill` | Child of WorkOrder; `vendorId` required (denormalised from work order for direct vendor payment queries); `transactionId` `@unique` — same constraint pattern as `InvoicePayment` |
| `AgentUsage` | Per-user AI token budget tracking; `endpoint` ('omni'|'rules'|'analyze'|'search'), `inputTokens`/`outputTokens`, daily cap via `AGENT_DAILY_TOKEN_CAP` env var (default 500,000) |
| `BackgroundJob` | DB-backed job queue for post-import work; `type` ('rules-agent'|'invoice-matching'|'receipt-matching'), `status` (PENDING/RUNNING/DONE/FAILED), `attempts` with 3-retry cap, `payload` JSON, `result` JSON, `lastError` |

---

## Key Design Constraints

- `costRate` and `tags` on quote line items are **internal-only** — never included in client-facing quote output or PDF
- The `/generate` page is the single quote-editing surface. It has two modes: when quote `status === 'DRAFT'`, it shows an inline editor for sections/items (description, quantity, unit, costRate, unitPrice, tags, isOptional). After "Generate Quote →", items are saved and the quote advances to SENT review mode.
- Fulfillment (`GET …/fulfillment`) is computed at query time — nothing extra stored
- Invoice number format: `{INITIALS}_{DDMMYYYY}_{SEQ}` — initials from `businessName` or `yourName`, fallback `INV`
- Invoice `businessName` falls back to `yourName` via `||`; only works if the field is absent (not empty string). `POST /api/preferences` strips `null` keys from the merged object so clearing a field actually removes it from the DB rather than storing `""`.
- `UserPreference.data` reads always go through `parsePreferences(raw)` — no inline `as Record<string,unknown>` casts
- Invoice download (both "Download PDF" button and the Download button inside the PDF preview modal) writes to `localStorage['pending-mark-sent']` when the invoice is a DRAFT, triggering the mark-sent prompt on next page load. The preview modal has its own Download button for this; the browser's native PDF toolbar download does not trigger the flow.
- Quote collapse: collapsing sums non-optional items; optional `sourceItemIds` stashed in collapsed item's `unit` field as `JSON.stringify({ optionalIds: [...] })`
- Project filter in `GET /api/transactions` uses canonical `projectId` param; deprecated `workspaceId` alias is still dual-accepted (conflicts rejected) — new client code uses `projectId` only
- Background work (rules agent, invoice matching) runs fire-and-forget after CSV import; use `Promise.allSettled` for critical paths
- Never log bank credentials — username/password must never appear in `console.log`
- `WorkOrder` is polymorphic — set either `jobId` OR `maintenanceRequestId`, never both; the work order panel passes the correct context field based on `context.type`
- `Bill.vendorId` is denormalised (vendor is also reachable via `bill.workOrder.vendor`) — this duplication is intentional to support direct vendor-level payment history queries without joining through WorkOrder
- Job detail margin (`totalInvoiced − totalCosts`) is server-computed at page render; it does not update client-side when the `WorkOrderPanel` creates new work orders. A page reload is required to see updated margin/costs in the summary strip.
