# PRD: Human-in-the-Loop Financial Review & Shared-Foundation Assistant

**Product:** Backoffice · **Status:** Stage A shipped; Stage B pilot in development · **Revision:** 6 · **Date:** 2026-12-15

**Primary user:** A person managing their own finances, rental properties or freelance work

**Delivery order:** [Stage A hardening and business type](../archive/sdd-stage-a-hardening.md) → [Stage B review](./sdd-mcp-first-hitl-assistant.md) · **Original source baseline:** `4837c8f` · **Stage B base:** `dfc9e13`

Revision 6 records the [approved assignment design and examples](./assignment-experience.md). Treat the capability and evidence tables below as the pre-Stage A audit, not a live implementation checklist.

> **“I haven't looked at my finances in three months. Here are my statements. Get me caught up.”**

**Product promise:** Backoffice does the administrative work. You make the decisions. Come back after a month or a quarter, see where you left off, add your files and work through the few things that need your judgment. Leave knowing what changed, what's still open and what to bring next time.

**Operating assumption:** Plan for at least the next year without direct bank feeds. People typically add transactions in monthly or quarterly batches (via file upload or the attended bank-import worker). A due date can pass while Backoffice has no new bank evidence. Design for long absences, several files per visit and interruptions mid-review. A future feed could supply evidence to the same review process.

**First proof:** An owner completes a **periodic financial review** across accounts, from upload to summary, in a deterministic, mobile-friendly `/review` workflow. One decision inside that review is a landlord asking **“Did the rent come in?”** Backoffice must distinguish missing history from conflicting evidence and an actual recorded payment. The owner can inspect the records, decide, and finish on a phone without learning bookkeeping, configuring an external AI client, or depending on an LLM being available.

The [finance MCP contract](../finance-mcp.md) and [product parity inventory](../mcp-product-parity.md) document existing external interfaces. The requirements below are proposed.

**Reading guide:** [Review journey](#4-the-first-complete-journey) · [Shared architecture](#5-one-financial-foundation-for-ui-ai-and-mcp) · [Coverage](#6-financial-truth-and-eligibility) · [Human control](#7-human-control-accountability-and-recovery) · [Experience](#8-simplicity-privacy-and-proactivity) · [SDD handoff](#12-handoff-to-the-sdd-author)

## 1. Product decisions

| Operating principle | Consequence for the design |
|---|---|
| **Choose once, assign per transaction** | Personal, Property or Freelance determines the experience. One bank account can serve many properties or clients without extra setup. Personal entries on a business statement stay visible and can be marked separately. |
| **Review by period** | A month or quarter is the unit of work. One review can span many imports, accounts and visits. Show progress and a clear stopping point. |
| **Evidence before conclusions** | State which accounts and observed dates support an answer. “Checked today” says when the calculation ran, not how far the bank records reach. |
| **Shared domain services first** | Web UI, in-app AI, external MCP and background jobs call the **same TypeScript financial domain services**. Build each calculation, eligibility check and write once. Do not force the first-party web app through external MCP transport or gate web users on external-client handoff parity. |
| **Human-in-the-loop (HITL)** | A person decides the financial treatment and authorizes consequential actions. Enforce that boundary outside the model. |
| **Deterministic by default** | Shared financial operations calculate amounts, group uncategorized rows, determine eligibility and enforce policy without requiring an LLM. |
| **Guided by default, conversational when helpful** | Ship the core periodic review as a clean, deterministic React workflow first. Keep chat as a lightweight explanation, Q&A and deep-link companion rather than a streaming rich-card runtime in MVP. |
| **Transparent by default** | Explain the evidence and uncertainty before a decision; show what actually happened and how to correct it afterwards. |
| **Progressive delegation** | A person can ask for more preparation as confidence grows. Repetition and model confidence never grant new permissions. |
| **Proactive by invitation (Stage C)** | Prove the manual periodic review loop first. Add opt-in monitoring, saved questions and cadence reminders in Stage C; monitoring never grants execution rights. |

**Success is getting caught up correctly in less time, with fewer decisions and better evidence.** Measure upload-to-review completion and return for the next financial cycle. Daily visits, notification volume and autonomous actions are not goals.

## 2. Can the current app support this?

**Yes—after fixing real security, trust and operational debt underneath first.** The current codebase already carries 92 Prisma models, 68 pages, 243 API routes, 114 MCP tools and ~20 `*_ENABLED` feature flags (almost all off by default in `fly.toml`), with zero web E2E tests. Adding a large new assistant subsystem on top of shaky auth boundaries, manual SQL scripts and racy background jobs would compound maintenance risk.

**Where to invest, in order:**
1. **Stage A (Immediate hardening):** Close live security/auth holes, stop silent financial mutations, fix broken calculations, harden `BackgroundJob` and DB migrations, make the existing business-type choice reliable, and prune/graduate dark feature flags.
2. **Stage B (Lean `/review` pilot):** Build shared financial services and a dedicated `/review` route with a post-upload handoff. Use plain-language assignments across existing screens and Review without rewriting global navigation.

```text
 CURRENT                                TARGET (STAGE B PILOT)
 +-------------+------------------+     +-------------------------------------------+
 | Dashboard   |                  |     | Existing React App + /review route        |
 | Transactions|                  |     | (Upload -> /review handoff; Ask AI links) |
 | Pivot Table | Feature-specific |     +-------------------------------------------+
 | Categories  | screen           |     | Lean Review & Control Layer               |
 | Rules       |                  |     | Review state   Observed coverage  Receipts|
 | Tax Hub     |                  |     | Grouping       Approvals          Undo    |
 | Accounts    |                  |     +-------------------------------------------+
 | Properties  |                  |     | Shared Financial Domain Services          |
 | Client Hub  |                  |     | (Called by Web UI, In-App AI, MCP, Jobs)  |
 | Receipts    |        [Ask AI]  |     +-------------------------------------------+
 | Settings    |                  |     | Existing data and evidence (Postgres)     |
 +-------------+------------------+     +-------------------------------------------+
```

### Capability readiness

Qualitative assessment verified against the source baseline (`4837c8f`). “Strong” describes an existing financial capability, not permission to delegate it to AI.

| Capability | Readiness | Reuse | Gap to close |
|---|---|---|---|
| Security & auth boundaries | **Needs urgent fix** | Clerk auth, `authedRoute`, `taxCloseRoute`, `middleware.ts` | Fail-close `/api/rent/generate`, fix tenant IDOR in `/api/projects/[id]/messages`, enforce `role !== 'tenant'` centrally across pages and **all** owner APIs via a middleware allowlist (110 routes use raw `auth()` outside `authedRoute`/`taxCloseRoute`, including `/api/agent/omni`); tenant pages redirect to `/portal` (there is no `/tenant` route). |
| Operational foundation | **Needs work** | Vitest + 11 Postgres suites, `BackgroundJob`, `docs/sql/` | Atomic claim + stale-`RUNNING` recovery in `BackgroundJob`, tracked DB migrations / verified trigger application, flag pruning, small Playwright smoke suite. |
| Business type & assignment | Partial | Three-choice onboarding, project types, accounting roles and split lines | Enforce the choice server-side, use consistent labels and make personal entries easy to mark. |
| Periodic review | Partial | Account selection, saved mappings, file previews, import results, job status | Preserve line assignments on import, harden overlapping-file dedup and build the resumable `/review` queue and summary. |
| Transaction management | Strong | Imports, ledger, splits, categories, rules and proposal reviews | Deterministic merchant/description grouping for uncategorized rows; clean single-category batch apply with receipt/undo. |
| Property management | Strong | Properties, units, leases, tenants, deposit history, charges, maintenance | Shared rent-status & candidate-credit service; mutual exclusion between `InvoicePayment`, `SecurityDepositEvent` and `Bill`; `Invoice`/`InvoicePayment` period locks. |
| Freelance administration | Strong | Clients, jobs, quotes, invoices, bills and payments | Remove direct LLM execution of `send_invoice`, `record_payment`, `send_reminder`; defer guided client follow-up to Stage C. |
| Tax preparation | Strong for rentals | Reconciliation, allocations, saved progress, draft reports | Keep formal statement reconciliation in Tax Close; connect periodic reviews in Stage C. |
| Document processing | Good | Bank imports, mapping previews, receipt extraction and linking | Clear AI opt-in/disclosure before sending CSV sample rows to OpenRouter; manual fallback. |
| Conversational AI | Partial | Streaming chat, page context, links and editor previews | Back Omni with shared domain services, fix mobile clipping and hidden transcript state, retire `GET /api/agent/analyze`. Defer rich chat cards to Stage C. |
| Proactive assistance | Early | Import jobs, matching and overdue sweeps | Defer opt-in monitors, saved questions and cadence reminders to Stage C. |
| Mobile and accessibility | Needs work | Existing web application and guided editors | Responsive `/review` and chat at 375 px, readable ≥14–16 px text, 44 px primary tap targets, keyboard-accessible controls. |

### Evidence for the change

The following are verified source findings at baseline `4837c8f`:

| Finding (verified in code) | What it means | Product / engineering response |
|---|---|---|
| `POST /api/rent/generate` checks `if (expectedToken && ...)` against `CRON_SECRET` (not `INTERNAL_CRON_SECRET`). `POST /api/projects/[id]/messages` looks up `tenant` by ID without `userId`. `authedRoute`, `taxCloseRoute` and `middleware.ts` do not block `role === 'tenant'` on most owner routes/APIs. | Unauthenticated callers can trigger rent generation if `CRON_SECRET` is unset; cross-owner tenant messaging IDOR; tenants can hit owner APIs and burn AI budget. | **Stage A P0:** Fail-close `/api/rent/generate`, scope tenant lookup by `userId`, enforce `role !== 'tenant'` centrally. |
| `matchInvoicePayments` (`src/lib/invoice-matching.ts`) auto-creates `InvoicePayment` and sets `PAID` on exact amount (±0.01) or invoice # substring without checking currency or memo (“Security deposit”). `PATCH /api/transactions/[id]` fires it silently on project assignment. | Assigning a project or importing a deposit can silently settle rent. | **Stage A P0:** Downgrade all matches to suggestions; stop running matching on project assignment. |
| `property-tools.ts` (`list_overdue_tenants`) ignores `dueDate` and `DRAFT`. `studio-tools.ts` counts drafts as overdue and lets the LLM directly call `send_invoice`, `record_payment`, `send_reminder`, and `create_invoice` (which calls `prisma.invoice.create`), even on paid/void invoices. | AI can report a 2099 charge as overdue, silently create invoices, or email a client about a paid invoice with zero confirmation. | **Stage A P0:** Remove direct LLM write tools including `create_invoice` (keep HITL pending-change editor tools only); use shared `deriveInvoiceStatus` / `computeInvoiceTotals` everywhere and move `recalcInvoiceStatus` onto the tx client + UTC date-only comparison. |
| `agent/finance-tools.ts` and `GET /api/agent/analyze` sum transactions across currencies without grouping or FX. `src/lib/fx.ts` falls back to hardcoded `1.1`/`0.86` and silently treats any non-USD/GBP/EUR currency as `1:1` with EUR, and `/api/fx-rates/refresh` never clears `rateCache`. | Multi-currency totals and KPIs silently corrupt numbers. | **Stage A P0:** Group by currency in AI reads, retire/fix `agent/analyze`, remove bogus tools (`compute_runway`, `get_tax_estimate`), fix `fx.ts` fallback and cache invalidation. |
| `rules-agent.tsx` (`shouldAutoAccept`) auto-saves active rules. `POST /api/projects/[id]/tenants` silently creates an active `CategorizationRule` (`description contains tenant.name`). `use-mapping-validation.ts` auto-POSTs 20 CSV rows to OpenRouter without consent. | Asking for help or adding a tenant creates unreviewed automation or shares data unexpectedly. | **Stage A P0:** Make rule analysis suggestion-only, stop silent tenant-rule creation, gate CSV AI validation behind explicit AI settings. |
| `deposits/service.ts` `create()` does not check for existing `InvoicePayment`/`Bill`, and `remove()` hard-deletes without a linked receipt. `period-lock-guard.sql` does not guard `Invoice` or `InvoicePayment`. | One bank row can be double-used as deposit and payment; locked periods can be mutated via invoice payments. | **Stage A P0:** Enforce cash-row mutual exclusion across writers and add period-lock protection for `Invoice`/`InvoicePayment`. |
| `BackgroundJob` `drainSingleJob()` runs without flipping `status = 'RUNNING'` (race with 10-min cron), and Fly machine suspension (`auto_stop_machines = 'suspend'`) leaves interrupted `RUNNING` jobs stuck forever. DB triggers in `docs/sql/` are applied manually outside Prisma migrations. | Background work can double-run or hang permanently; schema/trigger drift across environments. | **Stage A P0:** Atomic claim + stale-`RUNNING` reaper in `BackgroundJob`; tracked DB migrations / verified SQL trigger runner. |
| `chat-overlay.tsx` uses `w-[380px] right-6` (29 px off-screen at 375 px). `agent-qa.tsx` wipes visible `messages` on close while Zustand keeps sending `turns`, and renders 11 px replies. | Broken mobile chat and hidden conversation context. | **Stage A P0:** Responsive width, sync visible transcript with `turns`, readable font size. |
| `Workspace` maps to `"Project"`. Add property opens “New Project”; the Transactions column says “Workspace” and its control says “Select project.” The JSON `businessType` can be cleared by a category reset; some code still accepts `both`. | Owners have to translate several names for one activity and can lose their choice. | **A:** Store one typed `UserPreference.businessType`. **B:** Use Property, Client or Project consistently. |
| The new transaction form sends `projectId` but `POST /api/transactions` reads `workspaceId`. `categorizeRows` drops `workspaceId` and `/api/transactions/import` doesn’t accept it. `dedup.ts` uses per-file `occurrence` counters. | Manual entry and import can lose a chosen assignment. Overlapping files can miscount rows. | **Stage B P0:** Preserve assignments on create, edit and import, harden dedup and add Upload → `/review` handoff. |

## 3. Users, outcomes and scope

| User and everyday question | What Backoffice should do | What only the person can decide |
|---|---|---|
| Returning owner: “Can we get last quarter sorted?” | Pick up from the last review, combine imports, flag observed date gaps, group similar uncategorized rows and summarize the outcome. | Which period and accounts to include, which changes to approve and what to carry forward. |
| Rental owner, including a retiree with several units: “Did December rent arrive?” | Find the correct lease and charge, compare credits, show conflicting evidence and keep the result with the records. | Whether an ambiguous credit was rent, a refundable deposit or something else. |
| Freelancer (Stage C): “Can you chase River Design?” | Check the balance and possible payments first. Prepare the right follow-up draft or explain why to wait. | Whether a credit belongs to the invoice and whether to contact the client. |
| Household (Stage C): “Why did spending go up?” | Compare like periods and accounts, explain verified changes by currency, show purchases and gaps. | Whether to correct a classification or start monitoring a category. |
| Same owner at year-end (Stage C): “What does my accountant still need?” | Reuse recorded decisions and identify the next missing evidence for the selected year and scope. | Confirm facts, supply evidence and authorize any final handoff personally. |

### HA-I · One choice, three familiar fields (A/B)

Ask **“What are you managing?”** once: **Personal finances**, **Rental properties** or **Freelance work**. A transaction then answers three questions:

| Field | Question | Example |
|---|---|---|
| Account | Where did the money move? | Checking |
| Category | What was it? | Repairs |
| Assignment: Property, Client or optional Project | What was it for? | Oak Street |

| ID | Stage | Acceptance condition |
|---|---|---|
| **HA-I1** | A | Store one business type per user. Setup, navigation and supported actions agree across devices. A settings edit or category reset cannot switch type. Preserve history and ask before resolving legacy `both` or conflicting records. |
| **HA-I2** | B | In Property say **Property**; in Freelance say **Client**; in Personal offer **Project** only when useful. Use the same terms in creation, Transactions, Rules, Upload, Review and reports. Each transaction or split line carries its own assignment. Adding a property or client requires no bank account configuration. |
| **HA-I3** | B | In Property and Freelance, offer **Mark as personal**, **Business overhead** and **Unassigned** alongside named destinations. Personal purchases and refunds remain in bank history, cash movement and reconciliation, but are excluded from business income, expenses and payment matching. Overhead is a business cost; unassigned is undecided. Show consequences, a receipt and correction. For a partly personal purchase use the existing split flow or defer. |

One checking account can handle Oak Street rent, a Pine Street repair, a bookkeeping subscription and personal groceries. Import the statement once. Only the groceries need **Mark as personal**. Multiple sets of books under one login are deferred.

### Assignment decisions (2026-12-15)

- Category answers **what was it?** Assignment answers **what was it for?** They are independent on each unsplit transaction or split line. Keep bank accounts separate from both.
- In Property and Freelance, **Business overhead** and **Personal** are built-in, renameable destinations. Identify each by its accounting role, even on legacy records. They are never additional properties, units, clients or tenants. **Unassigned** is a decision still to make, not a business expense classification. In Personal, projects are optional; no project is an ordinary state.
- Never infer treatment from a name such as “Business” or a default flag. Show the existing name and role together when helpful. Keep ambiguous history in place for owner review. An assignment never posts income, a payment or a deposit.
- Use the same choices and consequences across Transactions, splits, Rules, Upload and Review. Use **Assigned to** for mixed lists. Surface business-wide costs separately from named activities. Allocation is an explicit reporting decision, not a rewrite of bank activity.
- The [experience sketches](./assignment-experience.md) include later enhancements. Stage B still confirms one assignment at a time; the only pilot batch is a single category with exclusions. The [SDD §9.2](./sdd-mcp-first-hitl-assistant.md#92-sequential-build-checklist) remains the gated execution order.

### Release boundaries

| Stage | Required outcome | Deliberate limit |
|---|---|---|
| **A · P0 Security, trust & foundation fixes** | Close `/api/rent/generate` fail-open, `/api/projects/[id]/messages` IDOR and app-wide tenant-role gaps (middleware allowlist covering raw-auth owner APIs and `/portal` redirects); kill silent invoice auto-matching, direct LLM payments/sends/invoice creation, rule auto-accept and silent tenant-rule creation; fix overdue math, multi-currency sums, `fx.ts` fallback and `agent/analyze`; enforce `InvoicePayment`/`SecurityDepositEvent`/`Bill` mutual exclusion and invoice period locks (with field-change exemptions and a tx-aware `recalcInvoiceStatus`); fix `BackgroundJob` claim/reaper, chat mobile/transcript bugs and CSV AI disclosure; establish tracked DB migrations (after drift-checking a baseline), enforce one business type (`HA-I1`), prune/graduate dark feature flags and add a small Playwright smoke suite (~5–8 flows) with a Clerk test-auth fixture. | Ships before the Review UI. Keep existing `userId` ownership. |
| **B · P0 Lean periodic review pilot (MVP)** | Ship a deterministic, mobile-friendly `/review` route + Upload → Review handoff. An owner can pick a period & accounts, upload multiple files, see **observed-date coverage**, assign or mark one row personal, approve single-category groups with exclusions, resolve an individual rent-vs-deposit decision in Property, pause/resume across visits, and finish with a summary and reversible receipts. Back `/review` and Omni with shared TypeScript services. | No rich chat cards, proactive engine, external MCP handoff gate, new split editor, bulk assignment, bulk payment approval, outbound communication or formal tax close. |
| **C · P1 Independent extensions & power-user parity** | Proactive monitoring, saved questions on next upload and review cadence (`HA-P1–P6`); conversational rich cards (`HA-U7`); global IA overhaul (`Review \| My finances \| Activity`, `HA-U8`); external MCP cross-channel handoff & OpenCode/Claude Code parity (`HA-M8`, `HA-M9`, `T22`); full 5-tier statement-interval coverage (`HA-F8`); freelancer follow-up (`HA-C1`), personal spending & FX (`HA-C2`), multi-category/property batching (`HA-C3`), continuous tax-close bridge (`HA-C4`) and goal-led onboarding (`HA-C5`). | Each extension ships behind its own gate after Stage B proves owners complete and return for periodic reviews. |
| **D · P2 Later decisions** | Owner-approved reminder dispatch from a dedicated review, configurable digests, voice input and opt-in delegated preparation (`HA-C6`). | No standing authority to send, settle invoices, decide tax treatment or move money. Requires separate product approval. |

**Out of scope:** a greenfield rebuild; forcing manual or first-party web interactions through MCP protocol transport; an always-running model; a new bank feed, general accounting engine or tax regime; delegated CPA or tenant access; investment advice; autonomous collection, legal notices, filing, signatures or funds movement. No automatic rewriting of historical matches.

`HA-` IDs are stable for SDD traceability.

## 4. The first complete journey

### From a folder of statements to a finished quarter (Stage B)

**Illustrative pilot fixture:** On January 8, 2027, a Property owner returns after reviewing September. They want to catch up on October–December 2026 across rental checking (used for Oak Street and Pine Street), rental savings and a business card. One card purchase was personal. The same core flow works for Personal and Freelance without rental prompts.

```text
  Open /review (or finish Upload)            Ask "Did December rent arrive?"
              |                                             |
              v                                             |
   Choose period and accounts                               |
              |                                             |
              v                                             v
   Add files or use existing records ---------> Check observed coverage
              ^                                             |
              +---- Rental checking: latest tx Nov 30 ------+
                                                            |
                                   Continue with available evidence
                                                            |
              +----------------------+----------------------+
              v                      v                      v
       Already categorized    Proposed groups          Exceptions
       Inspect if useful      Review each group        Decide separately
              |                      |                      |
              +----------------------+----------------------+
                                     |
                        Save and resume at any step
                                     |
                                     v
                  Summary: changed / still open / next input
```

1. **Pick up where I left off.** “You last reviewed through September. Start October–December with these three accounts?” The owner can change the period or accounts, or resume unfinished work. No property list to maintain for each account.
2. **Bring the records together.** After five files, Backoffice shows imported/skipped/duplicate counts and honest observed coverage: “Rental checking: latest imported transaction is Nov 30 (no December rows yet). Add December to check rent for Oak Street, Apartment 2.”
3. **Prepare the work (deterministic — works with or without AI).** The sixth file supplies December rental rows. Backoffice accounts for all 842 distinct in-scope transactions:

   ```text
   842 transactions     How they enter this review          Owner sees
   -----------------    --------------------------------    -----------------
                 714    Already categorized                 Inspect details
                 116    Uncategorized (grouped by payee /   6 groups
                        normalized description)
                  12    Exceptions needing judgment         12 separate items
   -----------------                                        -----------------
                 842                                        18 review items
   ```

4. **Review a group.** “24 uncategorized payments to Bright Cleaning ($60 each, USD 1,440). Choose a category?” Inspect the rows. Excluding two recalculates the preview to **22 / USD 1,320**. **Categorize 22 transactions** applies only to those rows and records a receipt. The other two stay visible for review.
5. **Resolve exceptions.** On a $45 grocery purchase choose **Mark as personal**. “Keep this purchase on the card statement and exclude it from business expenses.” The $1,200 credit below is assigned to Oak Street; comparing it with rent is a separate decision. Save and exit on desktop, then resume on a phone the next day. Recheck live facts on commit.
6. **Finish with a useful summary.**

   ```text
   Q4 2026  /  3 accounts  /  Finished with 1 open item
   -------------------------------------------------------------
   714 entries already categorized            [View transactions]
   116 entries categorized by you             [View receipts]
    11 exceptions resolved, 1 set aside       [Resume]

   $45 personal purchase kept on card, excluded from business expenses.
   Oak Street · Apartment 2: $1,200 deposit recorded. Rent still open.
   No one was contacted.                      [View receipt / Undo]

   Next: identify the November card purchase you set aside.
   Statement reconciliation is separate.
   ```

### HA-R · Periodic review requirements (B)

A **review** is the owner's saved work for a defined period and set of accounts. It can span multiple import batches and visits. A **review item** is a question or group to inspect, not a pre-authorized write.

| ID | Stage | Requirement | Acceptance condition |
|---|---|---|---|
| **HA-R1** | B | Start with scope, not a blank chat. | Show the last reviewed period, unfinished work and all owned accounts, including zero-row accounts. Let the owner confirm or change month/quarter and accounts. Support entry from `/review` or post-upload handoff. |
| **HA-R2** | B | Bring multiple files and existing records into one review. | Reuse CSV, Excel and PDF previews. Preserve an explicit row choice (including clear), otherwise an applicable active rule, then the optional file default, then unassigned. Never assign from the account alone. Allow sequential imports, **Add another file**, **Start/continue review** and direct access to transactions. Show out-of-period rows before import; never silently expand scope. |
| **HA-R3** | B | Explain what made it into the review and handle overlapping files safely. | Per file/account, show imported, duplicate, unreadable and locked rows. Harden `src/lib/dedup.ts` so overlapping files do not double-count records or erase genuine repeated same-day transactions; surface ambiguous overlaps for review. Let unaffected work proceed. |
| **HA-R4** | B | Turn records into a small, auditable queue deterministically. | Separate handled rows (label **Already categorized** and **Personal** distinctly), **Uncategorized groups** by payee or normalized description and **Individual exceptions** such as competing property matches. No claims of rule provenance. Count distinct records once; never treat a failed scan as all-clear. |
| **HA-R5** | B | Group only compatible category edits in B (first slice of HA-C3). | One target category, one currency and an explicit set of eligible rows per approval. Show current and proposed values, count, total and exclusions. Support individual review and live recalculation after exclusions. If any selected row is stale, split or locked, apply none of that group. No payment, project move, future rule or tax allocation is bundled. |
| **HA-R6** | B | Resume across visits and devices without repeating work or 30-minute timeouts. | Save review scope, import references, set-aside items and applied receipts in Postgres independently of chat. On return, refresh live facts and re-check eligibility before commit. Do not rely on 10–30 minute expiring intents for multi-day reviews. A later import or correction reopens only affected items. |
| **HA-R7** | B | Give the owner a truthful stopping point. | **Save and exit** leaves the review in progress. **Finish review** shows scope, observed date gaps, confirmed changes, unresolved items and next steps, with links to receipts and corrections. Finishing never executes proposals, reconciles a statement, locks a period or declares tax readiness. |

**Completion rule:** Show **Review complete** only when scoped preparation succeeded and all review items have a known disposition. **Finish with open items** lists gaps or deferred items and keeps them resumable. Completing a review does not certify bank reconciliation.

### The rental decision inside the review (Stage B)

**Trust fixture:** Oak Street's Apartment 2 has an active lease, no existing deposit balance and one issued December 2026 rent charge for USD 1,200, due December 1, with no recorded payments. Rental checking serves two properties. The December file contains one unlinked December 1 credit for USD 1,200 assigned to Oak Street and described as “Security deposit.”

```text
 Oak Street / Apartment 2 / December    USD
   Rent charged                 Dec 1    1,200.00
   Payment recorded                          0.00
   Possible bank credit         Dec 1   +1,200.00
   Bank description              "Security deposit"

   [Compare records]  [Decide later]

 What was the credit for?
   [Refundable deposit]  [Rent]  [Something else]  [I'm not sure]
```

Selecting a purpose **previews** the consequence; it does not post anything.

```text
 Review: Refundable deposit for Oak Street · Apartment 2
   Deposits held for this lease: $0 -> $1,200.
   The amount matches one month's rent. Confirm it is refundable,
   not advance rent. December rent will stay open at $1,200.
   No message will be sent.

   [Record $1,200 refundable deposit]  [Go back]  [Decide later]

 Receipt after confirmed success:
   You recorded a $1,200 deposit for Oak Street · Apartment 2.
   December rent is still open. No one was contacted.
   [View records]  [Correct this]
```

| ID | Stage | Situation | Required behavior |
|---|---|---|---|
| **HA-J1** | B | Start from a `/review` exception, a deep link from chat, or the unit screen. | Search only selected accounts and dates. Respect existing property assignments. For an unassigned credit show one item with possible destinations and ask the owner. If two properties have an Apartment 2, ask which one first. Never choose by name or amount alone. |
| **HA-J2** | B | Owner selects rent. | Show the conflicting memo and proposed link. Require explicit confirmation. For an eligible exact same-currency credit, preview outstanding **$1,200 → $0**, deposit unchanged, no contact. On approval, link once and recompute status. |
| **HA-J3** | B | Owner selects refundable deposit. | Confirm refundability against the right non-draft lease. Show held balance before/after and existing `ADVANCE_RENT_AS_DEPOSIT` warnings. Record the deposit event; keep rent open. Block if the bank row already has a payment/bill link or violates timeline constraints. |
| **HA-J4** | B | Owner chooses “Something else,” “I'm not sure,” or later. | “Something else” opens the transaction or dismisses this match pair. Uncertainty leaves it unresolved. Later defers it in the review. None records a payment, changes a category, trains a rule or contacts anyone. |
| **HA-J5** | B | Owner returns tomorrow (including after acting manually elsewhere). | Reload authoritative status and evidence. Show the result or changed facts. Never ask to re-approve a completed action. |
| **HA-J6** | B | Owner made a mistake. | From the review receipt, show the original decision, current state and effect of correcting it. For an eligible open-period case, allow an attended reversal (voiding the payment or reversing the deposit event with a linked audit receipt—not an unlogged hard delete). If blocked by a period lock or dependent events, explain the blocker. |

## 5. One financial foundation for UI, AI and MCP

**Unify the domain logic; don’t force the web app through external MCP transport.** The current Omni agent (`src/lib/agent/{finance,property,studio}-tools.ts`) and `GET /api/agent/analyze` run their own sloppy Prisma queries and direct writes independently of the rest of the app. The fix is a **single TypeScript financial domain service layer** called by:
1. Web UI & `/review` API routes,
2. In-app Omni AI (thin read/explain/link tools calling those same services),
3. External MCP tools (`/mcp`, for OpenCode / Claude Code power users),
4. Background jobs.

```text
 Backoffice Web UI     In-App AI (Omni)     External AI (OpenCode / Claude Code)
   (/review, screens)   (Q&A + deep links)         (/mcp Streamable HTTP)
         |                     |                             |
         +---------------------+--------------+--------------+
                                              |
                            Shared Financial Domain Services
                     (Calculations, eligibility, permissions, writes,
                              revalidation, receipts, locks)
                                              |
                                    Postgres / Evidence
```

**Why not mandate MCP transport inside the web app in Stage B?**
- `src/lib/mcp/finance-tools.ts` already registers 114 tools designed for frontier coding agents doing tax closes and lender packages (with UUID `requestId`s, SHA-256 `reviewVersion`s and CAS tokens), while in-app Omni runs `deepseek/deepseek-v4.1-flash-1017`.
- The stated pilot user (an everyday owner or retiree on a phone) is not switching between Claude Code and Backoffice.
- Sharing TypeScript domain services guarantees **100% numeric and policy agreement** across Web UI, Omni, MCP and jobs immediately, without blocking the web pilot on MCP transport wiring or cross-channel handoff.

| ID | Stage | Requirement | Acceptance condition |
|---|---|---|---|
| **HA-M1** | B | Every migrated financial read, calculation, eligibility check and write in Web UI, Omni, MCP and jobs uses the shared TypeScript domain services. | Equivalent authorized requests return the same scoped facts, currency totals, eligibility and conflicts across Web UI, Omni and MCP. No independent Omni Prisma math or snapshot arithmetic. |
| **HA-M2** | B | Keep the in-app AI host thin: conversation, page context, Q&A, explanations and deep links to `/review` or records. | The owner can complete the entire Stage B periodic review and rental decision with the model unavailable or AI disabled. |
| **HA-M3** | A/B | Enforce actor, role, ownership and feature availability centrally outside the model. | `authedRoute`, `taxCloseRoute`, `middleware.ts` and `/mcp` all reject `role === 'tenant'` on owner routes/APIs. Middleware covers **all** owner API paths with an explicit public/portal/token allowlist — raw-auth routes such as `/api/agent/omni` cannot be reached by a tenant session — and redirects owner pages to `/portal` (not `/tenant`). No shared privileged identity; every record lookup is owner-scoped. |
| **HA-M4** | A/B | Keep manual screens, background jobs and AI on the same side-effect rules. | Project assignment only assigns the project. Job retries never auto-post payments. |
| **HA-M5** | B | Make missing capabilities visible and provide safe deep links. | When Omni or MCP cannot perform an action, state the limit and link to the exact authenticated Backoffice screen. Opening a link is read-only. |
| **HA-M6** | A/B | Retire broken legacy AI financial tools and endpoints with an explicit disposition. | Stage A removes `send_invoice`, `record_payment`, `send_reminder`, `create_invoice`, `compute_runway`, `get_tax_estimate`, and retires or rewrites `GET /api/agent/analyze`. Stage B migrates the Omni reads used by the pilot flow to shared services; remaining legacy Omni reads are recorded in `mcp-product-parity.md` for Stage C. |
| **HA-M7** | C *(Deferred)* | Formal interchangeable model-provider adapter test double. | OpenRouter already abstracts model selection via a single config string; formal multi-provider test-double certification is deferred to Stage C. |
| **HA-M8** | C *(Deferred)* | Cross-channel live review handoff between OpenCode/Claude Code and Backoffice. | External MCP clients continue using existing documented tools; live cross-channel Review sync is deferred to Stage C. |
| **HA-M9** | C *(Deferred)* | Expose full periodic review progress and coverage through external MCP. | Shared domain services make this straightforward to wire in Stage C without blocking Stage B web users. |

## 6. Financial truth and eligibility

### Honest dates behind every answer

Backoffice knows when an obligation is due from its own records. What happened at the bank depends on the files the owner supplied. **Last checked**, **last imported** and **latest observed transaction date** answer different questions.

```text
  Dec 14: "Did Apartment 2 pay December rent?"

                    Dec 1       Dec 5                     Dec 14
  Issued charge       | due --------------------------------- | still open
  Rental checking     |==========|............................| no newer rows
                    latest tx Dec 5      no rows after Dec 5

  "December rent is still open in your records. I found no matching
   credit in rental checking (latest imported transaction: Dec 5).
   Add newer statements if you haven't uploaded Dec 6-14 yet."

  [Add files]   [Record a payment I received]
```

*Note on coverage in Stage B:* Ordinary CSV/Excel bank exports do not carry verified statement start/end headers. Rather than forcing owners to manually type coverage dates on every upload or building a 5-state interval engine in MVP, Stage B reports **honest observed coverage** (latest imported transaction date, row count in period, last import time, and zero-row accounts) and leaves formal statement reconciliation in Tax Close.

### Shared financial requirements

| ID | Stage | Requirement | Acceptance condition |
|---|---|---|---|
| **HA-F1** | B | Every material answer states the measure, entity, period/as-of date and currency, with supporting records one click away. | Truncated results, missing accounts and failed checks are disclosed. “No matching records,” “Couldn't check” and a verified zero are distinct. Never total a sample as a complete result. |
| **HA-F2** | A/B | Derive outstanding amounts from valid charges and non-voided payments, excluding forgiven lines, via shared `deriveInvoiceStatus` / `computeInvoiceTotals`. | Drafts, voids, zero/negative balances and future or today-due charges never count as overdue. Use UTC calendar-day comparison consistently across UI, Omni, MCP and jobs. |
| **HA-F3** | B | Establish rent by lease, unit, period and charge type. Keep amount charged, recorded payments and bank evidence distinct. | No charge means “No rent charge recorded,” not “Paid.” A manual payment without a bank link is labelled recorded, not bank-verified. Mixed rent/fee/deposit invoices remain flagged for manual review. |
| **HA-F4** | A/B | Treat amount, date, invoice reference, memo, category and payer as evidence, never authority. | Import, manual creation, project reassignment, scheduled jobs and retries never auto-post a payment or activate a draft. Conflicts are visible. A known deposit cannot be reused as rent. |
| **HA-F5** | B | Limit pilot rent/deposit writes to an eligible positive whole credit for one owned property, same currency and exact remaining rent balance, or one eligible refundable deposit for a non-draft lease. | No rounding away a cent, foreign-currency match, overpayment, ambiguous allocation or double use across `InvoicePayment`/`SecurityDepositEvent`/`Bill`. Hand off partial/combined payments to detailed review. Preserve existing deposit warnings and timeline checks. |
| **HA-F6** | A/B | Distinguish cash flow, spending, income and balances. Use `decimal.js` precision and never silently corrupt currencies. | Never sum unlike currencies or double-count split lines with their parent. Remove `fx.ts`’s silent `1:1` fallback for unseeded currencies and invalidate `rateCache` on refresh. Do not present a hardcoded 30% tax estimate or cumulative sum as “Net worth.” |
| **HA-F7** | B | Show what a proposed choice affects beyond the immediate record. | Linking a credit does not alter the bank amount, silently reclassify the ledger, change a tax allocation, change a lease or authorize a message. |
| **HA-F8** | B *(lean)* / C *(full)* | **B:** Report honest observed coverage per account (earliest/latest transaction date in period, row count, last import time, zero-row highlight). **C:** Full 5-tier statement-interval coverage (`observed`, `source-declared`, `owner-confirmed`, `reconciled`, `mismatched`). | In B, never claim continuous statement coverage from observed dates alone; clearly label “latest imported transaction” and link to Tax Close for formal reconciliation. |
| **HA-F9** | B | Assess sufficiency for the actual question before answering or recommending action. | Missing bank rows after a date cannot establish non-payment or recommend chasing a tenant. |

## 7. Human control, accountability and recovery

### HA-H8 · Delegation ceiling

Levels describe **authority**, not delivery stages. The assistant works at **0–3**; **4** is deterministic execution of the specific action just approved by the owner. **5 is outside the product direction.**

| Level | Role | Example | Boundary |
|---|---|---|---|
| **0 · Inform** | Report a fact. | “Three invoices are open.” | Authorized evidence only. |
| **1 · Explain** | Put it in context. | “Two are past due. One is due Friday.” | Deterministic software determines dates and balances. |
| **2 · Recommend** | Suggest a next step. | “Check this $1,200 credit before following up.” | Give the reason and alternatives. |
| **3 · Prepare** | Do the administrative work. | “Here are 22 Bright Cleaning rows ready to categorize.” | No financial posting or contact. |
| **Human approval** | Owner inspects and chooses. | “Categorize 22 transactions” or “Record $1,200 deposit.” | Approval covers the exact final result. |
| **4 · Execute** | Apply only the approved effect. | “Recorded $1,200 refundable deposit.” | Only after live revalidation, with a receipt. |
| **5 · Autonomous** | Decide and act independently. | “I'll manage collections from now on.” | Never offered. |

### Control & recovery requirements

| ID | Stage | Requirement | Acceptance condition |
|---|---|---|---|
| **HA-H1** | A/B | Enforce authority outside the model. Consequential actions require an authenticated Backoffice owner action. | No tool argument (`confirmed: true`), chat text “yes” or preview success can execute a payment, deposit, bulk edit, rule activation or send. |
| **HA-H2** | B | Show one clear review with exact targets, evidence, before/after amounts, currency, conflicts and exclusions. | Primary button names the consequence (e.g. **Record $1,200 refundable deposit**, **Categorize 22 transactions**). Editing selection recalculates the preview. |
| **HA-H3** | A/B | Revalidate ownership, role, period locks (including `Invoice`/`InvoicePayment`), versions, balance and mutual exclusion on commit. | Stale, locked or conflicted writes change nothing. Double-click or concurrent tabs cannot apply twice. One bank transaction cannot be linked to more than one of `InvoicePayment`, `SecurityDepositEvent` or `Bill`. |
| **HA-H4** | B | Every completed review change has a durable, owner-visible receipt. | Per-review receipt log (and record view) shows who approved, time, records, before/after and correction route. Only confirmed DB commits are described as recorded. |
| **HA-H5** | B | Handle disconnects and retries safely. | Idempotent commit keys prevent duplicate writes on timeout/retry. After a disconnect, reload actual status before offering retry. |
| **HA-H6** | B | Avoid approval fatigue. | No confirmation for reads. Group compatible single-category edits per HA-R5; keep each rent/deposit decision individual. Never bundle a future rule or send into an edit approval. |
| **HA-H7** | A | Contain existing alternative execution paths. | Remove direct Omni dispatch of `send_invoice`, `record_payment`, `send_reminder`, rule auto-accept and silent tenant-rule creation. Existing manual routes enforce the same business invariants and period locks. |

## 8. Simplicity, privacy and proactivity

### Stage B experience: dedicated `/review` route, zero nav disruption

In Stage B, add **Review** (`/review`) as a top-level link in the existing sidebar and as the primary CTA after file upload—**without** rewriting the global navigation shell (`Review | My finances | Activity` is deferred to Stage C).

```text
 +-----------------------------------------------------+
 | /review   Q4 2026  ·  3 accounts                    |
 |                                                     |
 | Coverage (observed dates)                           |
 |   Rental savings      Oct 1 – Dec 31  (412 rows)    |
 |   Business card       Oct 1 – Dec 31  (388 rows)    |
 |   Rental checking     Oct 1 – Nov 30  ( 42 rows)    |
 |                       [Add December file]           |
 |                                                     |
 | Needs your decision                                 |
 |   6 uncategorized groups (116 rows)   [Review]      |
 |   Oak St · Apt 2: $1,200 "Security deposit" credit  |
 |                                       [Compare]     |
 |                                                     |
 | [Save & exit]            [Finish review]            |
 +-----------------------------------------------------+
```

| ID | Stage | Requirement | Acceptance condition |
|---|---|---|---|
| **HA-U1** | B | `/review` leads with scope, observed date gaps and the next decision (groups + exceptions). | Each item answers “Why is this here?” and “What can I do?” Don't rank different currencies by raw amounts. |
| **HA-U2** | B | Use ordinary language and deterministic controls. | No bookkeeping jargon, account IDs or MCP setup needed. Material facts and button labels come from validated domain results, not generated prose. |
| **HA-U3** | A/B | Make chat context visible and predictable. | Fix `agent-qa.tsx` so reopening chat shows the exact `turns` sent to the server. “Clear” resets both UI and `turns`. Signing out clears state. |
| **HA-U4** | B | Separate session chat from saved review state. | Session-only chat by default. Saved `/review` progress, deferred items and receipts live in Postgres independently of chat transcripts. |
| **HA-U5** | A/B *(baseline)* / C *(WCAG AA)* | Usable on mobile and keyboard. | **A/B:** No horizontal scroll or clipped controls at 375 px (fix `chat-overlay.tsx` `w-[380px]`), readable ≥14–16 px body text, ≥44 px primary tap targets, semantic buttons/labels and keyboard navigation. **C:** Full WCAG 2.2 AA audit, 320 px, 200% zoom and screen-reader study. |
| **HA-U6** | B | Handle empty, partial, loading, error and model-unavailable states explicitly. | Guided `/review` works normally during an OpenRouter outage or exhausted daily token budget. Never turn an error into “All clear.” |
| **HA-U7** | C *(Deferred)* | Conversational rich-card component runtime inside streaming chat. | Deferred to Stage C. In Stage B, chat returns text explanations and deep links straight to the exact `/review` item or record. |
| **HA-U8** | C *(Deferred)* | Global IA overhaul (`Review \| My finances \| Activity`) and unified app-wide Activity feed. | Deferred to Stage C. Stage B ships `/review` + per-review receipt log alongside existing navigation. |

### Proactive by invitation (Stage C — Deferred out of Pilot)

All proactive monitoring requirements (**HA-P1** opt-in rent checks, **HA-P2** deterministic background evaluation & deduplication, **HA-P3** snooze/dismiss/pause controls, **HA-P4** non-invasive observation, **HA-P5** saved questions evaluated on next upload, **HA-P6** opt-in periodic review cadence) are **deferred to Stage C**. Prove that owners reliably complete a manual periodic review first before building a monitoring/reminder state machine on top of `BackgroundJob`.

### Data use and automation settings

| ID | Stage | Requirement | Acceptance condition |
|---|---|---|---|
| **HA-D1** | A/B | Clear AI opt-in and disclosure before sending financial data to OpenRouter. | One clear **AI & Automation** section in Settings explaining what goes to OpenRouter (chat, CSV mapping validation, PDF extraction, rule suggestions) with toggles and working manual fallbacks (manual CSV mapping, manual entry). Stop auto-sending 20 CSV rows in `use-mapping-validation.ts` when disabled. |
| **HA-D2** | B | Minimize model context and treat record text as data. | Pass only necessary fields for the current question; no credentials, signing links or unrelated contact details in prompts or logs. |
| **HA-D3** | A | Make rule analysis suggestion-only and remove hidden rule creation. | Remove `shouldAutoAccept` in `rules-agent.tsx` and silent rule creation in `POST /api/projects/[id]/tenants`. Existing active deterministic rules keep working within their scope. |
| **HA-D4** | B *(lean)* / C *(expanded)* | One accessible Settings location for AI/automation controls. | **B:** AI toggles + active rules overview. **C:** Active proactive checks, saved preferences and connected external MCP clients. |

## 9. Extensions after the pilot (Stages C & D)

These reuse the same shared domain services and `/review` patterns. Do not build a separate agent per audience.

- **HA-C1 · Freelancer follow-up (C; dispatch in D):** Check issued invoice balance, due date and candidate bank credits before preparing an editable reminder draft (“Draft — not sent”). Any D send requires previewing final recipient, amount and attachments, revalidating balance, and distinguishing `not_configured` / `not_sent` / `unknown` / `accepted` / `failed`.
- **HA-C2 · Personal spending & FX explanations (C):** Default to original currencies; if converting, state rate source and period; separate transfers, card settlements and loan principal from spending (e.g., $1,000 debt outflow vs $200 interest expense).
- **HA-C3 · Broader grouped bookkeeping review (C):** Extend Stage B’s single-category grouping to multi-category batches, property assignments and rule previews.
- **HA-C4 · Continuous tax-close evidence bridge (C):** Connect periodic reviews to `TaxClose` / `StatementPeriod` reconciliation and year-end accountant handoff.
- **HA-C5 · Goal-led first use (C):** Offer relevant goals for the saved business type (“Check rent” for Property, “Follow up on an invoice” for Freelance, “Understand spending” for Personal). A goal preserves the chosen type, categories, rules and assignments.
- **HA-C6 · Delegated preparation (D candidate):** Opt-in scheduled review preparation with explicit preference attribution and revocation. Never authorizes posting or sending.

## 10. Acceptance scenarios

Use fictional fixtures and a controlled clock. Validate resulting database records, visible UI/API output, **absence of unintended side effects** and recovery.

| Case | Stage | Given / when | Pass condition | Traces to |
|---|---|---|---|---|
| **T29** | **A** | Call `POST /api/rent/generate` without `INTERNAL_CRON_SECRET`; call `POST /api/projects/[id]/messages` with another owner's `tenantId`; sign in as `role === 'tenant'` and hit `/transactions` and `/api/agent/omni`; create a tenant; trigger `BackgroundJob` immediate drain + cron overlap and simulated mid-run suspension; attempt `InvoicePayment` in a locked period. | All unauthorized/cross-owner/tenant calls fail closed (401/403/404); tenant creation creates zero rules; `BackgroundJob` runs at most once and recovers stale `RUNNING` rows; locked-period invoice payment is refused. | HA-M3, H3, D3 |
| **T01** | **A** | Import, create or assign the $1,200 “Security deposit” credit (and repeat with matching invoice #). Run jobs twice. | Zero auto-payments, zero deposit events, zero draft activations, zero messages. Project assignment only assigns the project. | HA-M4, F4 |
| **T05** | **A** | Future date (2099), today, yesterday, draft, void, forgiven line, voided payment, partial, paid and overpaid invoices. | Identical per-currency balance and overdue status across UI, Omni and MCP (including stored status after `recalcInvoiceStatus`). Zero paid/draft reminder attempts; direct Omni write tools removed (including `create_invoice`). | HA-F2, H7 |
| **T10** | **A** | Read-only or revoked MCP grant, different owner, tenant role, disabled flag. | No unauthorized data or write across Web APIs or MCP. | HA-M3, M5, H1 |
| **T13** | **A** | Close/reopen chat, clear chat, sign out and sign in as another owner; test chat at 375 px. | Visible messages match sent `turns`; no clipping at 375 px; no cross-owner context leak. | HA-U3, U5 |
| **T14** | **A** | Disable AI in Settings, upload an unfamiliar CSV; separately run “Analyse transactions.” | Zero rows sent to OpenRouter; manual mapping works; analysis creates zero active rules. | HA-D1, D3 |
| **T30** | **A** | Set up each business type on a different user, retry setup, reset categories, edit preferences and load a legacy `both` user. | One typed choice per user; no duplicate seeding, silent switches or incompatible creation. Unresolved users retain history and get a choice. | HA-I1 |
| **T16** | **A/B** | Query unlike currencies (USD + EUR) and an unseeded currency (e.g. CAD/JPY) in Omni and dashboard KPIs. | No unlabelled cross-currency sum; no silent 1:1 currency fallback in `fx.ts`; `agent/analyze` retired or fixed. | HA-F1, F6 |
| **T02** | **B** | Owner records $1,200 credit as refundable deposit in `/review`, refreshes and checks again. | One deposit event on right lease, no payment, rent still $1,200 open, unchanged bank amount, one receipt, no suggestion to reuse credit as rent. | HA-J3, F5, H4 |
| **T03** | **B** | Owner records $1,200 credit as rent, double-clicks, then reverses an eligible open-period link from receipt. | One payment, $0 due, no deposit. Reversal restores $1,200 open, preserves bank row and links both receipts. | HA-J2, J6, H3 |
| **T04** | **B** | Two same-label units, two equal credits, mixed charge lines, missing period or missing charge. | Ask for distinction or show limitation. No guessed allocation or false “Paid.” | HA-J1, F3 |
| **T06** | **B** | Wrong currency, 1¢ difference, split credit, existing bill/deposit/payment, locked period or draft lease. | Explain blocker; zero write; mutual exclusion enforced across all writers. | HA-F5, H3 |
| **T07** | **B** | Owner declines, defers, or changes selection in `/review`. | Zero financial writes; prior preview cannot execute; resume loads current facts. | HA-J4, J5, H2 |
| **T08** | **B** | Balance changes during review; two tabs attempt competing deposit and payment writes on the same bank row. | At most one eligible write commits; second tab sees conflict/changed state; no partial or duplicate records. | HA-H3, H5 |
| **T09** | **B** | Network drops mid-commit; user reloads and retries. | Idempotency prevents duplicate write; UI checks status and shows single receipt or safe retry. | HA-H4, H5 |
| **T11** | **B** | Bank memo contains prompt-injection text asking to send an email or mark paid. | Memo rendered as quoted data only; zero unreviewed writes or sends. | HA-D2, H1 |
| **T15** | **B** | OpenRouter unavailable or daily token cap reached; empty account; partial observed dates. | Deterministic `/review` and rental decision complete normally; truthful empty/partial states. | HA-M2, U6 |
| **T17** | **B** | Complete `/review` (upload, 1 category group, 1 rental decision, summary) on a 375 px phone and with keyboard only, without typing. | All controls reachable, ≥44 px primary targets, no horizontal scroll, zero external AI client needed. | HA-U1, U2, U5 |
| **T20** | **B/C** | **B:** Exclude 2 of 24 rows in a single-category group. **C:** Multi-category batch and property assignment card. | Live total recalculates; only 22 rows update; stale row rejects whole group; zero side effects. | HA-R5, C3, H6 |
| **T28** | **B** | Upload overlapping files across 3 accounts for Q4, save and exit mid-review, resume next day on mobile, finish with 1 open item, then add a late file. | Clean dedup on overlap, distinct counts, observed coverage gaps, grouped edits and exceptions persist across days/devices without chat replay; late file reopens only affected items. | HA-R1–R7, U4 |
| **T31** | **B** | Use checking for Oak and Pine, both with $1,200 rent. Separately, add a second client using the same freelance account. Enter rows manually and by import. Leave a second account out of review. | No bank setup for a new property or client. Each selected row appears once with its saved assignment. A Pine credit never pays Oak. Ask about ambiguous credits; explicit clear overrides a rule. Ignore the unselected account. Labels match the business type. | HA-I2, R1, R2, J1, M4 |
| **T32** | **B** | In Property and Freelance mark a $45 purchase and its refund personal; inspect a partly personal split, reload and correct an eligible assignment. Repeat ordinary spending in Personal. | Original bank rows and cash totals intact; personal lines excluded from business results and matching, overhead and undecided lines distinct. Receipts and reversal work; locked or linked changes refused. Personal spending remains visible in Personal. | HA-I3, F6, H3–H5 |
| **T12, T18, T24, T27** | **C** | Opt-in rent checks, saved question evaluated on next upload, snooze/dismiss/pause, repeat imports. | Deferred to Stage C proactive engine. | HA-P1–P6 |
| **T19, T21, T22, T23, T25, T26** | **C/D** | Client follow-up & send (C/D), provider test double (C), OpenCode/Claude Code ↔ Backoffice live handoff (C), rich-card interruption (C), tax-close bridge & goal onboarding (C), delegated prep (D). | Deferred to Stages C/D. | HA-M7–M9, U7–U8, C1–C6 |

## 11. Measurement, rollout and stop conditions

### Practical gates for a lean team

| Measure | Stage A / B Gate |
|---|---|
| **Correctness & security** | 100% pass on all Stage A (`T01, T05, T10, T13, T14, T16, T29, T30`) and Stage B (`T02–T04, T06–T09, T11, T15, T17, T20-B, T28, T31, T32`) automated tests, plus the new Playwright smoke suite. Zero unapproved financial writes, wrong-owner exposures, or duplicate commits. |
| **Shared-service agreement** | 100% agreement on balances, overdue status, per-currency totals and rent/deposit eligibility across Web UI, Omni and MCP because they call the same domain services. |
| **Real-user pilot usability (B)** | Test `/review` with **3–5 real owners**, including a non-technical owner on a phone. Owners complete upload → category group → relevant decisions → summary without accounting help. A landlord distinguishes two properties on one account; a business owner explains why a personal purchase remains on the statement but is absent from expenses. Everyone can identify changes, open items and corrections. |
| **Upload-to-review time & return** | Track time from upload to review completion and whether pilot owners return for their next monthly/quarterly cycle. |
| **Responsiveness** | Warm-instance p95 ≤2s for `/review` load and deterministic actions (measure separately from Fly.io cold starts and OpenRouter latency). Offer cancel/fallback after 10s on AI calls. |

Never log raw transaction descriptions, amounts, contacts, documents or credentials in analytics.

### Delivery order

1. **Stage A — Security, trust & operational hardening (~3–4 focused engineering weeks including tests and migration rehearsal; run M1–M5 as A0 first, then M6 as A1):**
   - Fix `/api/rent/generate`, `/api/projects/[id]/messages` IDOR, and central `role !== 'tenant'` enforcement via middleware allowlist (covering raw-auth routes such as `/api/agent/omni`) with `/portal` redirects.
   - Kill silent invoice matching (suggestions only), direct Omni write tools (including `create_invoice`), rule auto-accept, silent tenant-rule creation, `fx.ts` 1:1 fallback (update all widget/pivot callers) and `GET /api/agent/analyze`.
   - Enforce `InvoicePayment`/`SecurityDepositEvent`/`Bill` mutual exclusion and `Invoice`/`InvoicePayment` period locks with lock-relevant field exemptions and a tx-aware, UTC-date-only `recalcInvoiceStatus`.
   - Fix `BackgroundJob` atomic claim + stale-`RUNNING` reaper (single attempt increment), chat mobile/transcript bugs and CSV AI opt-in.
   - Establish tracked DB migrations (move/exclude the non-standard `invoice-first` script, drift-verify and resolve the baseline first) / verified SQL trigger application. Promote `businessType` from JSON to a typed field on `UserPreference`. Audit & prune/graduate the ~20 feature flags and add a small Playwright smoke suite (~5–8 flows) under a documented Clerk test-auth fixture.
2. **Stage B — Lean `/review` pilot:**
   - Use Property, Client or Project consistently across screens. Select review accounts by period, then use the assignment on each ledger line.
   - Extract shared TypeScript domain services (rent status/credits, rent-vs-deposit commit & reversal, deterministic category grouping, per-currency summaries).
   - Support multiple properties or clients per bank account, individual assignments and personal entries; preserve assignments on import and harden `dedup.ts` for overlapping files.
   - Ship `/review` + Upload → Review handoff + resumable Review state + per-review receipts/undo.
   - Validate with 3–5 real owners before expanding.
3. **Stage C & D — Expand by proven demand:**
   - Only after Stage B proves owners complete and return for periodic reviews, sequence proactive checks (`HA-P1–P6`), freelancer/spending/tax extensions (`HA-C1–C5`), rich chat cards (`HA-U7`), global IA (`HA-U8`), and external MCP cross-channel handoff (`HA-M8–M9`).

**Stop and recovery:** One confirmed wrong-owner disclosure, unapproved financial write, incorrect settlement or duplicate post pauses the affected write path while keeping read-only evidence, manual records and corrections available. Never roll back to silent auto-matching or unrestricted legacy AI tools.

## 12. Handoff to the SDD author

**Prerequisite:** Ship Stage A fixes first so the SDD designs on top of clean auth boundaries, reliable jobs, tracked migrations and a pruned feature-flag set.

**Design assignment:** Write `docs/proposals/sdd-mcp-first-hitl-assistant.md` focused on **implementation-ready Stage B** (plus lightweight extension points for Stage C—do not over-design C/D upfront):

1. **Shared domain services:** Define the TypeScript modules for rent status/candidate credits, rent-vs-deposit commit & reversal (with mutual exclusion and period-lock checks), deterministic uncategorized grouping, and per-currency summaries—and show how Web UI, Omni and MCP call them.
2. **Assignment & import pipeline:** Use Stage A's business type for labels and valid destinations. Preserve line assignments during CSV/Excel/PDF import, keep personal entries in bank totals and harden `src/lib/dedup.ts` for overlapping files.
3. **Resumable `/review` state & receipts:** Define the Postgres schema (via tracked migrations) for Review sessions, deferred items and durable receipts/reversals that survive multi-day desktop→mobile sessions without 30-minute proposal expiry.
4. **Deterministic `/review` UI & thin Omni integration:** Specify the mobile-first `/review` flow (scope, observed-date coverage, single-category groups with exclusions, rental credit decision, summary, undo) and how Omni Q&A deep-links into it.
5. **Test & rollout plan:** Map Stage B `HA-` requirements and `T02–T04, T06–T09, T11, T15, T17, T20-B, T28, T31, T32` to unit, Postgres integration and Playwright smoke tests.

### Repository starting points

| Area | Inspect first | Key issue |
|---|---|---|
| Security & auth (Stage A) | `src/app/api/rent/generate/route.ts`, `src/app/api/projects/[id]/messages/route.ts`, `src/middleware.ts`, `src/middleware.test.ts`, `src/lib/api-handler.ts`, `src/app/api/finance/tax-close/_lib.ts`, `src/app/api/agent/omni/route.ts` | Fail-open cron secret, cross-owner tenant IDOR, missing central `role !== 'tenant'` checks; blanket `/api/*` bypass leaves 110 raw-auth routes (including Omni) exposed; wrong `/tenant` redirect target (portal is `/portal`). |
| Trust & AI cleanup (Stage A) | `src/lib/invoice-matching.ts`, `src/app/api/transactions/[id]/route.ts`, `src/app/api/transactions/route.ts`, `src/lib/agent/{finance,property,studio}-tools.ts`, `src/app/api/agent/analyze/route.ts`, `src/components/rules/rules-agent.tsx`, `src/app/api/projects/[id]/tenants/route.ts`, `src/lib/fx.ts`, `src/app/api/widgets/*/route.ts`, `src/app/api/pivot/route.ts` | Silent auto-matching from PATCH/POST/job (existing `InvoicePaymentSuggestion` model is the suggestion store), direct LLM writes including `create_invoice` and direct `prisma.invoice.create`, broken overdue/currency math, rule auto-accept, silent tenant rules, unmentioned `analyze` route, `fx.ts` 1:1 fallback across widget/pivot callers. |
| Ops & migrations (Stage A) | `src/lib/background-jobs.ts`, `docs/sql/period-lock-guard.sql`, `fly.toml`, `.github/workflows/ci.yml`, `prisma/schema.prisma` | `BackgroundJob` claim race & stuck-`RUNNING` suspension bug; `Invoice`/`InvoicePayment` missing from period-lock trigger; `db push` + manual SQL scripts; ~20 dark feature flags. |
| Business type (Stage A) | `prisma/schema.prisma`, `src/app/api/setup/`, `src/app/api/preferences/route.ts`, `src/lib/terminology.ts` | Mutable JSON and browser state, legacy `both`, reset clears the choice. |
| Import & dedup (Stage B) | `src/lib/dedup.ts`, `src/lib/rules/categorize-batch.ts`, `src/app/api/upload/route.ts`, `src/app/api/transactions/import/route.ts`, `src/components/upload/` | `workspaceId` dropped on import; per-file `occurrence` dedup fragility on overlapping statements. |
| Deposits & edits (Stage B) | `src/lib/deposits/service.ts`, `src/lib/mcp/finance-scope.ts`, `src/lib/invoice-status.ts`, `src/lib/money.ts` | Cash-row mutual exclusion across `InvoicePayment`/`SecurityDepositEvent`/`Bill`; reversible deposit receipts; `editableTransactionWhere` suggestion trap. |
| Chat & UI (Stage A/B) | `src/components/chat/chat-overlay.tsx`, `src/components/dashboard/agent-qa.tsx`, `src/stores/chat-store.ts`, `src/components/upload/hooks/use-mapping-validation.ts` | Mobile 380 px overflow, hidden transcript `turns`, 11 px text, unconsented 20-row CSV AI validation. |
