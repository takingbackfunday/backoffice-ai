# PRD: MCP-First, Human-in-the-Loop Financial Assistant

**Product:** Backoffice · **Status:** Proposed, ready for system design · **Revision:** 1 · **Date:** 2026-12-14

**Primary user:** A person managing their own finances, rental properties or freelance work

**Next deliverable:** `docs/proposals/sdd-mcp-first-hitl-assistant.md` · **Source baseline:** `4837c8f`

> **A financial assistant that does the work, while you make the decisions.**

**Product question:** How little does a person need to know about financial administration to manage their financial life successfully? Today the person must know which feature to open, when to use it and how to interpret the result. Move that work into Backoffice. Let them start with a question or a decision and go as deep into the records as they want.

**Scope:** This is a product-wide change to how the existing application works. The first proof is a landlord asking **“Did the rent come in?”** Backoffice should find the charge, compare the bank evidence, explain a conflict, help the owner resolve it and show the result. The owner should be able to do that from a phone without learning bookkeeping, configuring an external AI client or trusting a guess.

The [finance MCP contract](../finance-mcp.md) and [product parity inventory](../mcp-product-parity.md) document existing interfaces. The requirements below are proposed. Design the shared experience and controls for all audiences, then specify the trust fixes and rental pilot in detail.

**Reading guide:** [Container and readiness](#2-can-the-current-app-support-this) · [AI architecture](#5-one-financial-interface-for-ai) · [Delegation](#7-human-control-accountability-and-recovery) · [Everyday experience](#8-simplicity-privacy-and-proactivity) · [SDD handoff](#12-handoff-to-the-sdd-author)

## 1. Product decisions

| Operating principle | Consequence for the design |
|---|---|
| **MCP-first** | The Backoffice assistant becomes a client of Backoffice's Model Context Protocol (MCP) capabilities. Retire duplicate in-app financial tools workflow by workflow. Build each financial capability once. |
| **Human-in-the-loop (HITL)** | A person decides the financial treatment and authorizes consequential actions. Enforce that boundary outside the model. |
| **Deterministic by default** | Shared financial operations calculate amounts, determine eligibility and enforce policy for screens, AI clients and jobs. |
| **Conversational by design** | Start with the person's intention. Conversation supports guided controls, evidence and follow-ups as well as text. No external AI account or training required. |
| **Proactive by invitation** | Start on request. The owner chooses what to monitor and when to be interrupted. Monitoring never grants execution rights. |
| **Transparent by default** | Explain the evidence and uncertainty before a decision; show what actually happened and how to correct it afterwards. |
| **Progressive delegation** | A person can ask for more preparation as confidence grows. Repetition and model confidence never grant new permissions. |

**Success is fewer decisions to make and better-informed decisions when they matter.** Increasing the number of autonomous actions, model calls, notifications or chat messages is not a goal.

## 2. Can the current app support this?

**Yes. Evolve the React application and existing financial foundation.** The current container is a feature-based financial management app with an assistant attached. The sidebar varies by business type. Dashboard KPIs and charts precede chat; a floating panel supplies help elsewhere. It is a useful workbench for someone who knows what to do. It does not consistently guide someone from an everyday question to a finished decision.

```text
 TODAY                                  TARGET EXPERIENCE
 +-------------+------------------+     +-------------------------------------------+
 | Dashboard   |                  |     | Personal financial assistant              |
 | Transactions|                  |     | Conversation  |  Today  |  Activity       |
 | Pivot Table | Feature-specific |     +-------------------------------------------+
 | Categories  | screen           |     | Intelligence and control layer            |
 | Rules       |                  |     | Context       Priorities   Permissions    |
 | Tax Hub     |                  |     | Memory        Decisions    Explanations   |
 | Accounts    |                  |     | Monitoring    Approvals    Accountability |
 | Properties  |                  |     +-------------------------------------------+
 | Client Hub  |                  |     | Existing financial capabilities           |
 | Receipts    |        [Ask AI]  |     | Ledger, rent, invoices, bills, tax...     |
 | Settings    |                  |     +-------------------------------------------+
 +-------------+------------------+     | Existing data and evidence                |
                                        +-------------------------------------------+
```

**Where to invest:** the middle layer. Here “layer” means shared product responsibilities; it does not prescribe a new service, database or autonomous agent. The existing financial screens remain directly usable. The assistant must know when to use their underlying capabilities, when to hand off a task and when to stop.

### Capability readiness

Qualitative assessment at the source baseline. “Strong” describes an existing financial capability, not permission to delegate it to AI. A workflow becomes delegable only when evidence, authorization, outcomes and recovery work together.

| Capability | Readiness | Reuse | Gap to close |
|---|---|---|---|
| Transaction management | Strong | Imports, ledger, splits, categories, rules and proposal reviews | Explain exceptions and let the owner settle groups of like decisions. |
| Property management | Strong | Properties, units, leases, tenants, deposit history, charges, maintenance | Resolve the right lease and period in conversation; reconcile conflicting payment evidence. |
| Freelance administration | Strong | Clients, jobs, quotes, invoices, bills and payments | Connect the question, evidence, prepared response and approval end to end. |
| Tax preparation | Strong for rentals | Reconciliation, allocations, saved progress, draft reports | Plain-language monthly guidance and honest coverage limits outside rental close. |
| Document processing | Good | Bank imports, mapping previews, receipt extraction and linking | Informed data sharing, verification and correction. |
| Conversational AI | Partial | Streaming chat, page context, links and editor previews | Shared facts, visible continuity and reusable interactive reviews. |
| Proactive assistance | Early | Import jobs, matching and overdue sweeps | One invited, ranked list with deduplication, pause and resolution. |
| Personal financial understanding | Early | Accounts, projects and preferences | Explicit goals, context and permissioned memory across tasks. |
| Trust and permissions | Partial | Ownership checks, grants, review pages and selected receipts | The same protections and history across entry points. |
| Mobile and accessibility | Needs work | Existing web application and guided editors | Responsive conversation, readable evidence and accessible decision controls. |

### Responsibilities of the intelligence and control layer

| Responsibility | What must be shared across workflows | Requirements |
|---|---|---|
| Context and memory | Current subject, selected scope, deliberately saved preferences and resumable work. Distinguish all four from a chat transcript. | HA-U3–U4, HA-D2–D4 |
| Monitoring and priorities | Detect a change, decide whether it warrants attention, rank it and stop resurfacing it once resolved. | HA-P1–P4, HA-U1 |
| Permissions and approvals | Know what the current actor can inspect, prepare and authorize, independently of the model or screen. | HA-M3, HA-H1–H3 |
| Decisions and explanations | Present the same facts, conflicts, possible choices and consequences wherever a decision begins. | HA-F1–F7, HA-U7 |
| Accountability | One outcome and correction history for the same action, visible from the conversation, record and Activity. | HA-M8, HA-H4–H5 |

### Evidence for the change

The following are source findings and isolated checks with fictional records, mocked services and local browser renders. They establish reproducible failure modes, not production incidents, frequency estimates or customer research.

| Finding | What it means for a person | Product response |
|---|---|---|
| A property credit labeled “Security deposit” settled the only open $1,200 rent invoice in a test. Assigning a project in the app can trigger matching; the dedicated MCP property move explicitly avoids it. | Organizing a transaction can change who appears to owe money. | Separate assignment, discovery and payment. Require review even for an exact match. |
| A charge due in 2099 appeared on the overdue tenant list. A client draft counted as overdue. The reminder tool called the mock mailer for a fully paid invoice. | Someone could chase a person who owes nothing today. | Use the same dates, balances and eligibility tests everywhere; recheck before contacting anyone. |
| At a test rate of €1 = US$1.10, US$100 + €100 returned US$210 in dashboard expenses and `-200.00` without currency in an in-app tool. A debt split produced $200 of expenses versus a $1,000 outflow. | The owner has to reconcile Backoffice's answers. Some different measures are being presented as if interchangeable. | Define the question, scope and units before calculating. Explain cash movement separately from spending. |
| “Analyse transactions” requested activation of a simulated rule before review. Spreadsheet mapping can share up to 20 sample rows for AI validation independently of the rule-suggestion setting. | Asking for help can create a lasting instruction or disclose data unexpectedly. | Separate analysis, file processing, one-time changes and future rules. |
| Reopening chat hid the last exchange, yet it was sent with the next question. At 375 px the panel started 29 px off-screen and replies used 11 px text. | The user cannot tell what the assistant knows or comfortably review an action. | One visible context, clear reset and mobile-first review. |

**Build on what works.** The app already has import previews, pending editor changes, payment suggestions, a refundable deposit history, owner review pages, period locks and saved tax-review progress. MCP already has typed reads, scoped writes, review links and some replay-safe proposals. Reuse these patterns with their actual restrictions. A listed tool or feature flag is not proof that a complete journey works.

## 3. Users, outcomes and scope

| User and everyday question | What Backoffice should do | What only the person can decide |
|---|---|---|
| Rental owner, including a retiree with several units: “Did December rent arrive?” | Find the correct lease and charge, compare credits, show conflicting evidence and keep the result with the records. | Whether an ambiguous credit was rent, a refundable deposit or something else. |
| Freelancer: “Can you chase River Design?” | Check the balance and possible payments first. Prepare the right follow-up or explain why to wait. | Whether a credit belongs to the invoice and whether to contact the client. |
| Household: “Why did spending go up?” | Compare like periods and accounts, explain the largest verified changes, show purchases and gaps. | Whether to correct a classification or start monitoring a category. No approval needed to see the answer. |
| Same owner at year-end: “What does my accountant still need?” | Reuse recorded decisions and identify the next missing evidence for the selected year and scope. | Confirm facts, supply evidence and authorize any final handoff personally. |

One person can have all three goals. Age, income, technical experience and a prior business-type selection must not determine capability or permission.

### Release boundaries

| Stage | Required outcome | Deliberate limit |
|---|---|---|
| **A · P0 trust fixes** | Stop silent settlement and rule activation, remove direct model execution of payments and sends, correct misleading answers or withdraw them, establish data-use choices and one financial contract for migrated work. | Can ship before a new home screen. Do not wait for full MCP parity to stop incorrect behavior. |
| **B · P0 rental pilot (MVP)** | An existing owner with a lease, rent charge and imported credit can ask, inspect, defer, approve **one** rent payment or refundable deposit in Backoffice, verify and initiate a correction. Optional in-app rent checks, minimal Today and Activity included. | One owner, one unit/lease and rental period per decision, one whole same-currency credit. No outbound communication, split allocation or bulk payment approval. |
| **C · P1 independent extensions** | Guided client follow-up, personal spending, grouped bookkeeping review, monthly evidence checks and goal-based first use. Migrate each corresponding AI workflow after parity checks. | Each extension has its own release gate. The first client release stops at a draft and attended handoff. |
| **D · P2 later decisions** | Consider owner-approved reminder dispatch from a dedicated review, configurable digests, voice input and broader opt-in memory after pilot evidence. | No standing authority to send, settle invoices, decide tax treatment or move money. Requires separate product approval. |

**Out of scope:** a greenfield rebuild; forcing manual interactions through MCP; an always-running model; a new bank feed, general accounting engine or tax regime; delegated CPA or tenant access; investment advice; autonomous collection, legal notices, filing, signatures or funds movement. No automatic rewriting of historical matches. No changes to production configuration are implied.

`HA-` IDs are stable for SDD traceability. Sections 4–8 are mandatory for A/B where applicable; requirements explicitly assigned to C/D apply before those extensions ship. Section 9 specifies the extensions. Milestones in §11 distinguish the two P0 gates.

## 4. The first complete journey

**Illustrative fixture:** It is December 14, 2026. Apartment 2 has an active lease, no existing deposit balance and one issued December rent charge for USD 1,200, due December 1, with no recorded payments. Rental checking has one unlinked December 1 credit for USD 1,200 on that property described as “Security deposit.” The owner has not confirmed the purpose.

```text
 Owner: Did Apartment 2 pay December rent?

 Backoffice: I can't confirm that yet. There's a $1,200 credit,
 but the bank calls it a security deposit.

   Apartment 2 / December                 USD
   Rent charged                 Dec 1    1,200.00
   Payment recorded                          0.00
   Possible bank credit         Dec 1   +1,200.00
   Bank description              "Security deposit"

   [Compare records]  [Decide later]

 What was the credit for?
   [Refundable deposit]  [Rent]  [Something else]  [I'm not sure]
```

Selecting a purpose **prepares** the decision. It does not settle the invoice. The owner can inspect the bank entry, the charge and the lease, or return without losing their place.

```text
 Review: Refundable deposit for Apartment 2
   Deposits held for this lease: $0 -> $1,200.
   The amount matches one month's rent. Confirm it is refundable,
   not advance rent. December rent will stay open at $1,200.
   No message will be sent.

   [Record $1,200 refundable deposit]  [Go back]  [Decide later]

 Activity after confirmed success:
   You recorded a $1,200 deposit for Apartment 2.
   December rent is still open. No one was contacted.
   [View records]  [Correct this]
```

| ID | Situation | Required behavior |
|---|---|---|
| **HA-J1** | Start by typing, choosing “Check rent,” opening the unit or following an MCP review link. | Reach the same scoped record and decision. If two properties have an Apartment 2, ask which one first. Never choose by name similarity. |
| **HA-J2** | Owner selects rent. | Show the conflicting memo and the proposed link. Require the owner to resolve the conflict explicitly. For an eligible exact credit, preview outstanding **$1,200 → $0**, deposit unchanged, no contact. On approval link once and recompute. |
| **HA-J3** | Owner selects refundable deposit. | Confirm refundability against the right lease. Show the actual held balance before/after, including any existing lease-based balance and warnings. Record only the supported deposit event. Keep the rent charge open. If the event would duplicate a balance or evidence is insufficient, stop for review. |
| **HA-J4** | Owner chooses “Something else,” “I'm not sure,” or later. | “Something else” offers review of the original transaction or rejection of this particular match. Uncertainty leaves it unresolved. Later offers a return time. None records a payment, changes a category, trains a rule or contacts anyone. |
| **HA-J5** | Owner returns tomorrow, including after acting in another client. | Reload authoritative status and evidence. Show the result, outstanding question or changed facts. Never ask them to approve a completed action again. A new review after expiry must use current facts. |
| **HA-J6** | Owner made a mistake. | From Activity show the original decision, current state and effect of correcting it. For an eligible open-period case allow an attended correction with a linked receipt. If blocked by a lock or later dependent events, explain the blocker and open the relevant record. |

**Completion** means the owner can answer “What was recorded?”, “What is still owed?” and “Was anyone contacted?” A clear unresolved answer is successful assistance when evidence is insufficient; it is not counted as a resolved payment.

## 5. One financial interface for AI

**Retire the second financial tool library; keep the in-app AI host.** The current Omni agent can query financial records and take actions independently of the MCP server used by external clients. The same database underneath does not guarantee the same answer or the same effect. The target is a single MCP catalog for AI with common financial operations below it.

```text
 CURRENT                                  TARGET

 App UI    Omni AI    External AI          Backoffice app        External AI
   |          |            |               conversation          client
   |       App tools    MCP tools          + model host          + its model
   |          |            |                     |                   |
 Logic A   Logic B      Logic C                  +---------+---------+
   |          |            |                               |
   +----------+------------+                      MCP capabilities
              |                                Read / Prepare / Review
          Database                                         |
                                         Manual UI/API ----+---- Invited jobs
                                                           |
                                            Shared financial operations
                                           Calculations and permissions
                                          Approval and activity history
                                                           |
                                                Records and evidence
```

**MCP is the AI capability interface, not the whole application.** It does not host a model, own the presentation or prove the user approved a change. The app supplies those experiences. For example, a person editing an invoice manually uses the existing editor and API. An AI helping with that invoice uses the MCP contract for financial facts and proposals. Both must reach the same business rules. An invited check uses ordinary software and needs no model round trip.

| ID | Requirement | Acceptance condition |
|---|---|---|
| **HA-M1** | Every migrated first-party AI financial read, calculation, lookup and proposal, including context used before the first tool call, must use the canonical MCP capability contract. | Equivalent requests from the Backoffice host and an external MCP client return the same scoped facts, eligibility, conflicts and next steps for equivalent permissions. No independent Omni query, financial snapshot or arithmetic can supply a second answer. |
| **HA-M2** | Keep the host small: manage the model, conversation, visible scope, tool selection, presentation, interruption and usage budget. | Changing the model cannot change access, financial results or approval requirements. Navigation and unsaved editor previews may remain local. The owner can complete guided review with the model unavailable. |
| **HA-M3** | Use the signed-in actor, current role, granted operations, feature availability and record ownership on every call. Show the model only the capabilities needed for the task; enforce restrictions independently of discovery. | No shared privileged identity. A read-only connection can inspect but cannot store proposals or apply changes. A tenant cannot act as an owner. Missing permission gives one relevant next step; no silent upgrade, repeated retry or fallback to a stronger tool. |
| **HA-M4** | Keep manual screens, scheduled checks and MCP on the same financial rules, including side effects. | Same supported operation and scope produce the same result or reason for refusal. Project assignment only assigns the project. A job retry never converts a finding into payment. |
| **HA-M5** | A missing capability must be visible. Support plain-text clients as well as rich cards. | Give the best supported answer, identify the gap and link to a specific signed-in Backoffice review when available. Preserve the subject and return path. Opening a link is read-only. Viewing status never initiates an approval. |
| **HA-M6** | Retire app-specific financial tools per workflow, with an explicit disposition for every old entry point. | Before switching a workflow, demonstrate equal or better outcomes, a tested handoff or an explicit withdrawal. After switching, the old route cannot still execute the superseded behavior, including via old clients, retries or flags. |
| **HA-M7** | Keep the model provider interchangeable. The host adapts model-specific conversation and tool-calling behavior. | Demonstrate replacement with a second compatible provider or test double without rewriting tools, calculations, review controls or receipts. Recheck data-use consent before changing processors. No silent provider fallback. |
| **HA-M8** | Maintain one decision history for supported actions across channels. | A proposal started in an external assistant can be reviewed in the app. A manual decision updates Today, the record and Activity. An authorized client can refresh the outcome without duplicating it or importing another client's transcript. Identify the initiating channel and the actual approver separately. |

**Transport decision for the SDD:** choose how the Backoffice host consumes the same registered tools (remote MCP or a demonstrably equivalent in-process binding). A shared database, copied tool definitions or a separate set of app functions with similar names do not satisfy HA-M1. Prove parity for inputs, validation, identity, authorization, outputs, errors, feature gates and side effects. The app must work without the owner manually setting up an MCP connection.

### What belongs to the container?

MCP lets someone work in an assistant they already use. Backoffice controls the complete guided experience, including accessible review and recovery. Feature availability below is conditional on actual grants and enabled capabilities. A future mobile client should consume the same capabilities; a native app is not a pilot dependency.

| Experience | Backoffice web app | Connected assistant using MCP |
|---|---|---|
| Ask questions and inspect transactions | Available; migrate to shared measures and evidence. | Available for supported, authorized reads. |
| Review changes | Existing review pages; add in-context reviews and receipts. | Partial today. Return a scoped summary, review link and status when the client cannot complete the step. |
| Complete property work | Detailed screens exist. Guide the supported rental decision end to end. | Limited property context today. Extend evidence and preparation first; keep new consequential approval attended. |
| Interact with rich cards | Build reusable controls in the existing React app. | Client-dependent. Supply the same facts, options and a usable text/link route. |
| Receive proactive assistance | Today owns invited checks, visibility and pause. | No dependency on clients running in the background or delivering notifications. |
| Remember preferences and work | Backoffice owns consented preferences and task state. | Only explicitly supported, authorized context. No assumption of shared chat memory. |
| Access an inclusive experience | Backoffice owns responsive layout, keyboard access and guided alternatives. | Client-dependent; a person can finish in Backoffice without installing another client. |

### Capability disposition

| Existing surface | Target | Gap the SDD must account for |
|---|---|---|
| Omni finance, property and Studio tools; cached financial snapshot | Replace migrated financial behavior with MCP-backed reads and preparation. | `list_invoices` is gated and returns summaries. It alone cannot establish unit, period, rent lines, payment evidence or ambiguous credits. Define the minimum added reads needed; do not expose entire tenant files. |
| Dashboard analysis, transaction search, KPI and detailed record views | AI uses the shared contract; ordinary reports use shared calculations. | A text-to-filter translator can stay local to the host, but resulting financial data and summaries follow the same filters and definitions. |
| Invoice and quote editor, site navigation, streamed answers | Preserve useful first-party interactions. | A pending edit stays visibly pending with Confirm/Undo. Review is tied to the exact open record. Never replay an edit into a newly opened editor. Saving does not imply sending. |
| Rules, upload mapping, OCR, receipt matching and import jobs | Keep specialized processing where appropriate; apply the same consent and review principles. | Inventory existing automation separately. File extraction is not a reason to maintain another financial tool stack. An automatic receipt link is not proof of reconciliation. |
| Existing MCP direct edits, proposals and review pages | Preserve documented interfaces outside the migrated scope. Reuse safe review and receipt behavior. | Existing direct-resolution options are not universal proof of human approval. Map overlapping paths and address them before claiming coverage. |

## 6. Financial truth and eligibility

| ID | Requirement | Acceptance condition |
|---|---|---|
| **HA-F1** | Every material answer states the measure, relevant entity, period/as-of date and currency. Show important uncertainty in the answer, with supporting records, included accounts, exclusions and freshness one step away. | A person can reproduce the answer. Truncated results, missing accounts, stale data and failed checks are disclosed. “No matching records,” “I couldn't check” and a verified zero are distinct. Never total a sample as a complete result. |
| **HA-F2** | Derive the outstanding amount from valid charges and non-voided payments, excluding forgiven lines. Distinguish charge status, past-due amount and eligibility to contact. | Drafts, voids, superseded charges, zero/negative balances and future or today-due charges do not count as overdue. A partial invoice may have a past-due remainder. Use the same calendar day across clients, including the due-date boundary. A lease's late-fee grace period is not automatically a new invoice due date or authority to charge a fee. |
| **HA-F3** | Establish rent by lease, unit, period and charge type. Keep amount charged, recorded payments, bank evidence and verified statement coverage distinct. | No charge means “No rent charge recorded,” not “Paid.” A manually recorded payment without a bank link is described as recorded, not bank-verified. A lease amount alone does not create an invoice. Mixed rent/fee/deposit invoices without an allocation remain ambiguous. |
| **HA-F4** | Treat amount, date, invoice reference, memo, existing category and payer as evidence, never authority. | Import, manual creation, reassignment, scheduled work and retries cannot auto-post a payment or activate a draft, even with a unique amount or invoice-number match. Conflicts are visible. A known deposit cannot be reused as rent. |
| **HA-F5** | Limit pilot writes to an eligible positive whole credit for one owned property, same currency and exact remaining rent balance, or one eligible refundable deposit for a non-draft lease. | No rounding away a cent, foreign-currency match, overpayment, ambiguous allocation, protected cash use or double use across payment/deposit/bill records. Show partial and combined payments as evidence and hand off to detailed review. Preserve existing deposit warnings, refundability checks and timeline constraints. |
| **HA-F6** | Distinguish cash flow, spending, income, balances and net worth. Use shared monetary precision and explicit conversion policy. | Never sum unlike currencies or count both split lines and their parent. Do not label cumulative transactions “Net worth,” infer a balance from missing history or present a default tax percentage as the owner's liability. Where a verified measure is unavailable, name the supported measure instead. |
| **HA-F7** | The owner must see what a proposed choice affects beyond the immediate record. | Linkage does not alter the bank amount, silently reclassify the ledger, change a tax allocation, change a lease, certify a statement or authorize a message. Surface relevant inconsistencies for separate review. |

**Important distinction:** `summarize_transactions` includes transfers and returns totals by currency. Keep that contract. A question about spending needs a defined spending measure. Identical questions must agree; different questions can legitimately return different numbers.

## 7. Human control, accountability and recovery

### Initiative and authority are independent

**Proactivity** answers “Who starts the conversation?” **Autonomy** answers “Who makes and executes the decision?” Move from answering on request to noticing issues by invitation while keeping authority with the owner.

```text
                          HIGH AUTONOMY
                                ^
     Executes on instruction    |  Independently manages finances
     without a review           |  (outside this product)
                                |
 REACTIVE <---------------------+----------------------> PROACTIVE
                                |
     START                      |  TARGET, BY INVITATION
     Answer when asked -------->|  Notice, explain, prepare, wait
                                |
                           LOW AUTONOMY
```

### HA-H8 · Delegation ceiling

Each workflow must declare how far it can go. Levels describe **authority**, not the delivery stages A–D. The assistant works at **0–3**; **4** is deterministic execution of the specific action just approved by the owner. **5 is outside the product direction.**

| Level | Role | Example for a freelancer | Boundary |
|---|---|---|---|
| **0 · Inform** | Report a fact. | “Three invoices are open.” | Authorized evidence only. |
| **1 · Explain** | Put it in context. | “Two are past due. One is due Friday.” | Software determines dates and balances. |
| **2 · Recommend** | Suggest a next step. | “Check this transfer before following up.” | Give the reason and alternatives. |
| **3 · Prepare** | Do the administrative work. | “Here's a draft for the other invoice.” | No financial posting or contact. Clearly label saved proposals. |
| **Human approval** | Owner inspects and chooses. | “Send this reminder to Ari” or “Discard.” | Approval must cover the exact final result. |
| **4 · Execute** | Apply only the approved effect. | “The provider accepted the reminder.” | Only for a released action after revalidation, with a receipt. Sending is a D example, not in B/C. |
| **5 · Autonomous** | Decide and act independently. | “I'll manage collections from now on.” | Never offered. |

**Progressive delegation in practice:** “Check December rent” → “Check this property after each import” → “Prepare the comparison when something looks wrong.” Every expansion is opt-in and reversible. Repeated approvals never become standing authority to post the next payment. A previously approved deterministic categorization rule can do exactly what it says; it does not let the model create or widen a rule.

### Who does the work?

| Deterministic software | AI, when useful | Human |
|---|---|---|
| Calculate rent and invoice balances, check due dates, find missing statements and flag possible duplicates. | Understand a question, identify what needs clarifying and explain verified changes in spending. | Resolve ambiguous evidence, decide financial treatment and correct assumptions. |
| Validate scope and permissions, rank findings, apply approved operations and record outcomes. | Suggest classifications, summarize conflicts and draft a client or tenant message for review. | Choose checks, confirm a group of edits, authorize contact and decide what to remember. |

No separate, continuously running AI agent is needed for each domain. An owner who declines AI processing can still inspect the calculation, choose an outcome and see a receipt.

### Authority by action

| Action | Allowed without a fresh approval? | Required owner experience |
|---|---|---|
| Read, compare, calculate, explain | Yes, within the requested or previously enabled scope. | Show evidence and limits. A read cannot reserve a record or change edit eligibility. |
| Notice an issue | Only for a check the owner enabled, or in response to a request. | Non-blocking finding with a reason, last check and next step. No financial or external effect. |
| Draft or simulate | Yes, within the request. | Label “Draft” or “Preview.” Say what is saved. Never imply that a preview is a completed change. |
| Save a proposed change | Requires an explicit request to prepare/review and the appropriate grant. | Store only a pending review; expose scope, expiry and how to discard it. It grants no authority to apply. |
| Record payment/deposit, correct a record, apply grouped edits or activate a new rule | No. | Owner reviews the exact effect, then takes a clearly labeled action. Changes to past entries and future automation are separate decisions. |
| Contact someone or send a document | No. | No assistant dispatch in the pilot. Later, the owner reviews the final recipient, message, amount, attachments and payment instructions in Backoffice before any supported send. |
| Bank sign-in/MFA, sensitive document entry, signatures, lock changes, final tax approval, issuing financial statements | Attended only, where already supported. | Navigate to the appropriate authenticated screen. Never imply that a conversational answer completed the step. |

| ID | Requirement | Acceptance condition |
|---|---|---|
| **HA-H1** | Enforce authority outside the model. For new consequential pilot actions require an authenticated Backoffice owner control, inline or on a dedicated page. | An MCP grant, tool argument such as `confirmed: true`, text “yes,” a model-generated button, knowledge of a link, or tool success on a preview cannot authorize execution. The model may request review and read status, never manufacture approval. |
| **HA-H2** | Show a single review with the actor, exact targets, source evidence, before/after amounts and currency, conflicts, effects, exclusions, expiry and correction options. | The primary action names the consequence. Offer change/back, decline and later. Editing the target, amount, selection, message or recipient requires a fresh preview. No preselected approval or generic “Continue” to commit. |
| **HA-H3** | Revalidate ownership, access, lock, versions, balance, eligibility and competing links when applying. | Stale, expired, revoked or conflicted approvals change nothing. A double click, timeout retry or concurrent review cannot apply twice. One credit cannot be posted simultaneously as a deposit and a payment, including via manual paths. |
| **HA-H4** | A completed financial change has a durable, owner-visible receipt. | Activity shows who proposed and approved, channel, time, records, result, relevant before/after, evidence and correction route. Only a confirmed result can be described as recorded. Keep a correction linked to the original decision, subject to retention policy. |
| **HA-H5** | Distinguish stopping the conversation from cancelling work. | After a disconnect, show “Checking what happened” and read status before offering another attempt. Reuse the same decision for an exact retry. Never create a replacement while the result is unknown. A failed or expired attempt is not a completed action. |
| **HA-H6** | Avoid approval fatigue. | No confirmation for ordinary reads or follow-up questions. One informed approval per independent consequence. In C, group like low-risk edits, allow exclusions and show totals by currency. Never bundle a send, future rule or unrelated financial effect into another approval. |
| **HA-H7** | Contain existing alternative execution paths. | Remove direct AI dispatch of `send_invoice`, `record_payment` and `send_reminder` for the protected experience. Existing suggestion acceptance, direct payment, posting jobs and manual reminder routes must enforce the relevant business invariants. Test with optional MCP direct approval both enabled and disabled. |

**Compatibility boundary.** Some current MCP operations accept owner-stated edits or support direct resolution under `MCP_DIRECT_APPROVAL_ENABLED`; single-row reassignment also has client elicitation. Do not treat these as verified approval for new payment, deposit or send operations. Do not expand or silently revoke unrelated existing grants. The SDD must identify any overlapping legacy operation that can produce a protected effect, constrain it at the point of execution or block rollout of that workflow. Publish the exact scope of the guarantee.

**Patterns to assess for reuse:** transaction change sets for grouped before/after review; property reassignment for a narrow side-effect statement; bulk tax allocations for selection and exceptions; debt payment splits for evidence-based previews; tax-close reviews for resumable progress and live blockers. These illustrate parts of the pattern. Their current approval channels, expiry, retention and reversal semantics differ.

### State a person can rely on

```text
 Finding -> Inspect -> Prepare -> Awaiting your review
     |                     |             |        |
   Later                Edit/back     Decline   Approve
     |                                   |        |
   Resume                          No change   Recheck facts
                                                |          |
                                           Changed       Eligible
                                                |          |
                                         Review again   Apply once
                                                           |
                                                Receipt -> Correction
```

A **finding** is an observation; a **proposal** is a time-limited choice; a **receipt** is evidence of an outcome. Snoozing a finding does not extend an approval. Dismissing a match is not forgiving a debt. If the owner declines, old review controls for that decision must no longer apply it. An interrupted or uncertain result is neither success nor failure until checked.

## 8. Simplicity, privacy and proactivity

### B pilot: one place to ask, one place to see the result

```text
 Today                     My finances                  Activity
   |                            |                           |
 Ask or choose a task      Detailed records             What changed
 Needs your decision       Accounts / Properties        Who approved
 Decided / set aside       Invoices / Reports           Why / Correct
```

**Conversation is a way to work across all three destinations.** It starts on Today and follows the owner into a record or Activity. My finances keeps the detailed workbench accessible. A card should open the actual decision, not a page where the owner must find it again.

```text
 +-----------------------------------------------------+
 | Backoffice           Today   My finances   Activity |
 |                                                     |
 | Rental checking / Last checked today at 09:15       |
 | 1 decision needs you                                |
 |                                                     |
 | Apartment 2 / Is this $1,200 credit rent?           |
 | The bank says "Security deposit."                   |
 | [Compare records]                       [Later]     |
 |                                                     |
 | What I checked                                      |
 | December rent for 3 units. 2 payments recorded.     |
 | [Show all three]                 [View activity]    |
 |                                                     |
 | [Ask about your records...                       ]  |
 +-----------------------------------------------------+
```

| ID | Requirement | Acceptance condition |
|---|---|---|
| **HA-U1** | Today leads with the most useful next decision. Show up to three items before “View all,” grouped by underlying issue. | Each item answers “Why now?”, “What did you check?” and “What can I do?” Prioritize unresolved conflicts before follow-up, then deadlines and material impact. Don't rank different currencies by raw amounts. Show completed work separately. |
| **HA-U2** | Use ordinary language and one question at a time. | The owner can choose a guided answer, type freely, see supporting records or say “I'm not sure.” No prompt needs technical vocabulary, account IDs or MCP setup instructions. Material facts and action labels come from validated results, not generated prose. |
| **HA-U3** | Make conversation context visible and predictable. | Today and the floating assistant show the same active thread and subject. Reopening shows the context that will be used. “New conversation” clears prior turns and pending conversational actions, including late arrivals. Switching account/owner cannot carry over context. Revalidate the entity when navigating. |
| **HA-U4** | Separate session chat from saved work and memory. | Session-only chat by default. A fresh session can recover a pending task or receipt from records without recovering a hidden transcript. Explain which saved facts are used and how to edit or erase them. No automatic personal memory from casual remarks or past-year tax clues. |
| **HA-U5** | Let people complete the journey on their device. | At 320 and 375 CSS px, no clipped controls or horizontal page scroll. Support 200% text zoom, keyboard operation, logical focus, screen-reader status updates and reduced motion. Target WCAG 2.2 AA, at least 16 px body text and 44 × 44 px primary touch targets. No reliance on color alone. |
| **HA-U6** | Handle first use, no data, partial data, loading, failure, unavailability and completion explicitly. | With no records, ask for the smallest relevant input. With missing data, state what's known and where coverage ends. With a model outage or exhausted budget, offer the same guided records and outstanding reviews. Never convert an error to “All clear.” |
| **HA-U7** | Make the conversation a functional review surface. Extend the current text/link/editor response model to support reusable, structured interactive components. | In B, show an evidence comparison, choices, editable selection, consequence preview, attended approval and receipt. Support follow-ups without losing the selection. Today, conversation and the record use the same decision. In C, add grouped selection and editable drafts. |
| **HA-U8** | Introduce Today as the pilot home, keeping a direct route to full financial screens. | A novice can finish the rental task without finding a module. An experienced owner can still open the dashboard, pivot table, reports and individual records, make a manual decision and return to the updated thread. Bookmarks and sign-in return paths still work. |

**Interaction contract for HA-U7:** the app renders known components from validated financial results. Each shows subject and scope, source, status, available choices and an accessible text equivalent. Users can inspect a source, change the selection, ask “Why?” and return to the same decision. A selection is not approval. An unsupported, incomplete or stale response must never produce an enabled commit button. Keep streaming explanation separate from the authoritative review. The SDD owns the response format and compatibility plan for existing streams.

### Proactive by invitation

```text
 New information (e.g. import completed while the owner was away)
       |
       +-- Check not enabled -> no assistant monitoring
       |
       +-- Check enabled -> deterministic comparison
                                |
                  +-------------+----------------+
                  |                              |
           No decision needed             Owner input needed
                  |                              |
        Update last check; record          Rank and group findings
        any authorized rule result         Prepare evidence and options
                  |                              |
               Activity                        Today
                                                 |
                                    Review now / Later / Decline
```

In the left branch, the check itself is read-only. Activity can report work done separately by an existing, expressly approved rule. A quiet check need not generate a notification or a timeline entry for every transaction.

| ID | Requirement | Acceptance condition |
|---|---|---|
| **HA-P1** | Default to on-demand. After a useful result, offer “Check this property's rent when I add transactions?” Explain scope, timing, where findings appear and how to stop. | Only explicit opt-in enables the new ongoing check. Declining still allows manual checks. No external notifications or background model calls for this feature in B. |
| **HA-P2** | Use deterministic checks on relevant changes even when nobody is chatting. Refresh on opening Today. | One unresolved issue per underlying decision. Duplicate imports, retries and reopening do not multiply cards. Activity in another surface refreshes or resolves the finding. Old evidence never silently becomes a fresh result. |
| **HA-P3** | Give the owner control over attention. | “Later” hides the item until the chosen time unless materially new evidence changes the decision. Explain why it returned. Rejecting a match suppresses that unchanged pair. Pause stops new checks and prompts without losing receipts or outstanding reviews. Show last successful check, scope and gaps. |
| **HA-P4** | Keep checking non-invasive. | Enabling a check, opening Today or inspecting a finding cannot change financial records, activate rules, block edits, contact a person or consume proposal quotas. When the check cannot run, say that coverage is incomplete. |

### Data use and automation settings

| ID | Requirement | Acceptance condition |
|---|---|---|
| **HA-D1** | Before external AI processing, explain what data goes where, for what purpose and under what retention terms. Separate in-app chat, file extraction/mapping, rule suggestions and external client access. | No sampled rows, document or financial context go to a provider without the applicable informed choice. Show the actual provider path. Offer manual spreadsheet mapping and an alternative input route if PDF processing is declined. A rule preference cannot authorize file sharing. |
| **HA-D2** | Minimize information given to the model and distinguish Backoffice retention from third-party client history. | Only necessary records and fields for the current task. No raw statements, credentials, signing links, tax identifiers or unrelated contact details in routine model context, diagnostics or analytics. Treat record text as data. Owners can see and revoke connected access; explain what revocation and chat reset do and do not erase. |
| **HA-D3** | Make “Analyse” suggestion-only, including high-confidence results. | Show examples, exceptions and impact before applying. Offer “Change these entries,” “Use this rule in future” and “Skip” separately. Existing explicitly enabled deterministic rules may continue within their defined scope; neither prior AI confidence nor an old auto-accepted label proves owner consent. Surface uncertain legacy automation for review rather than silently extending it. |
| **HA-D4** | Provide one accessible location for controls. | Show active checks, saved preferences, rule scope, connected services, file-processing choices and what requires approval. Pausing checks, disabling AI processing and revoking a connection have distinct, explained effects. No global setting overrides a required approval. |

## 9. Extensions after the pilot

These are product contracts for reuse of the same capabilities and review experience. Do not build a separate agent per audience.

### HA-C1 · Freelancer follow-up (C; dispatch gated separately in D)

> “Invoice 104 was due December 5. Your records show $650 outstanding, but there's a $650 transfer from River Design. Let's check that before contacting Ari.”

1. Establish the exact issued invoice, currency, due date, balance, prior reminders, evidence freshness and candidate payments. A plausible payment takes precedence over a reminder. A missing bank feed is not proof of non-payment.
2. Offer **Compare payment**, **Different payment** or **Later**. Once confirmed paid, remove the follow-up. If still eligible, prepare an editable message and open the relevant attended review. Show “Draft — not sent.” No assistant send in C.
3. Before any D send, preview the complete outgoing message including recipient, subject, cents, payment instructions and attachments. A change to any of them, a new payment or a changed balance invalidates approval. Prevent duplicate sends after timeout. Suppress overdue reminders for ineligible invoices.
4. Distinguish **not configured**, **not sent**, **result unknown**, **accepted by provider**, **delivered** and **failed** based on available evidence. Never claim delivery from a request alone. Offer a correction draft, not “Undo email.”

### HA-C2 · Personal spending (C)

> “I found US$100 and €100 of groceries in November across these two accounts. That's about US$210 at the example November rate. Your card history ends November 18, so this is a partial total.”

- Default to original currencies. If converting, name the display currency, rate source, relevant period and any missing rate. Missing rates leave separate totals. Label date and coverage differences before making comparisons.
- Show the purchases and exclusions behind a number. For spending, separate transfers, card settlements and loan principal from actual expenses; distinguish refunds and uncertain classifications. In a $1,000 debt payment with $800 principal and $200 interest, show **$1,000 cash out; $200 interest expense**. Never double count the parent or card settlement.
- Give a supported explanation of **what changed**, not invented motives. If a month is incomplete, offer a like-for-like comparison or ask for missing data. No habit tracking or new monitoring without invitation.

### HA-C3 · Grouped bookkeeping review (C)

HITL should turn hundreds of records into a small number of meaningful decisions. For example, a November review of **184 entries** shows **156** covered by previously approved rules, **25** proposed edits and **3** exceptions that need judgment. Show each group separately.

| Proposed category | Items | USD |
|---|---:|---:|
| Cleaning expenses | 12 | 420.00 |
| Property maintenance | 8 | 810.00 |
| Office supplies | 5 | 150.00 |
| **Proposed, not applied** | **25** | **1,380.00** |

Offer **Review 25 changes**, **Review individually** and **Later**. The owner can inspect and exclude rows. If they exclude two, recalculate totals and offer approval of exactly 23. No change to excluded entries or future behavior. A stale selection applies nothing; show what changed. Honor each existing proposal's actual limits. If a single atomic review across categories is unsupported, disclose the separate compatible groups and approvals before proceeding.

**A second example: editing a property assignment inside the conversation.** The owner can ask a follow-up about a row or change the destination without switching tools.

```text
   Which expenses belong to Oak Street Apartments?

   [x] Home Depot                 USD 145.00
   [x] Plumbing Services          USD 320.00
   [ ] Amazon                     USD  48.00

   Property: [Oak Street Apartments v]
   [Review 2 expenses / USD 465.00]   [Edit]
   [Ask why these were suggested...        ]

   After review: [Assign 2 expenses]   [Decline]
```

Changing the destination or selection refreshes the preview. The final effect is a property assignment for the selected rows only. It never settles an invoice or starts a future rule.

### HA-C4 · Continuous evidence and year-end handoff (C)

For an invited monthly review, carry forward the evidence, account, date, property and owner's decision. Use existing live review progress and next actions; reopen affected questions when evidence changes. Name the most useful missing account and month. Example: “Rental checking: nine months checked against statements, two confirmed by you. October still needs a statement.”

Keep imported, categorized, owner-confirmed, statement-reconciled, mismatched and unresolved facts distinct. Resolve the year and scope before summarizing. Do not combine overlapping closes. Separate tax intake consent from close progress and projected candidates from confirmed records. A rental review is not the person's full return. Offer an authenticated draft for the preparer with scope, gaps and evidence. No automatic sharing, filing determination, final approval or silent reuse of last year's answers.

### HA-C5 · Goal-led first use (C)

Ask “What would you like help with today?” Offer check rent, follow up on an invoice, understand spending or get organized for taxes. Allow more than one over time, plus “Explore first.” Show one useful result or clearly marked example before requiring detailed setup. Request only the missing input for the selected task. Adding a goal must preserve categories, rules, workspaces, approvals and transaction assignments. Maintain existing sign-in return links and in-progress onboarding.

### HA-C6 · Personalization and delegated preparation (D candidate)

With permission, use a saved goal or preference to tailor what Backoffice prepares. For example, “On Fridays, show me unpaid client invoices and prepare a review list.” Explain which preference caused a recommendation, show its scope and cadence, and allow changes or removal. Pausing stops new preparation. Previously recorded work stays visible. Never infer a new goal from age, income or transaction patterns. Delegating preparation cannot authorize posting a payment or sending a reminder.

## 10. Acceptance scenarios for the SDD

Use fictional fixtures and a controlled clock. Exercise relevant scenarios through the app host, direct screens/APIs, external MCP and jobs where they can cause the same effect. Validate the resulting records, visible answer, **absence of unintended effects** and recovery, not just tool names or model wording. All requirement references in the last column share the `HA-` prefix.

| Case | Given / when | Pass condition | Traces to |
|---|---|---|---|
| **T01** | Import, create or assign the $1,200 “Security deposit” credit. Repeat with a matching invoice reference. Run the job twice. | Zero payments, deposit events, draft activations and messages. One reviewable conflict when checking is enabled. Project assignment itself only assigns. | HA-M4, F4, P2 |
| **T02** | Owner follows the deposit branch, refreshes and asks again. | One held event for the correct lease, no payment, rent still $1,200 open, unchanged bank amount and one retrievable receipt. No suggestion to reuse the credit as rent. | HA-J3, F5, H4 |
| **T03** | Owner verifies rent instead, double-clicks, then corrects an eligible open-period link. | One payment, $0 due, no deposit. Correction restores the correct open amount, preserves the bank entry and links both receipts. | HA-J2, J6, H3 |
| **T04** | Two same-label units, two equal credits, mixed charge lines, missing period or missing charge. | Ask for the missing distinction or show the limitation. No guessed allocation or false “Paid.” | HA-J1, F3 |
| **T05** | Future date (2099), today, yesterday, draft, void, forgiven line, voided payment, partial, fully paid and overpaid. | Same per-currency balance and due classification everywhere. Only eligible past-due remainders enter overdue totals. No paid reminder attempt, including through the old chat route. | HA-F2, H7 |
| **T06** | Wrong currency, one-cent difference, split credit, existing bill/deposit/payment, locked period or invalid lease. | Explain the relevant blocker to an entitled owner. No pilot write. Do not bypass an existing protection via another surface. | HA-F5, H3 |
| **T07** | Owner declines, snoozes, changes their selection or lets a review expire. | No financial action. The prior decision cannot execute after decline, replacement or expiry. Resume with current facts; snooze does not grant or prolong authorization. | HA-J4, J5, H2 |
| **T08** | Balance changes during review; owner and another tab attempt competing deposit/payment actions. | At most one eligible effect. The other review shows the changed state; no partial or duplicate records. | HA-H3, H5 |
| **T09** | A connection drops before or after commit; the conversation is stopped. | Check status first; recover one receipt or a safe retry. No fabricated success, duplicate work or automatic resubmission. | HA-H4, H5 |
| **T10** | Read-only or revoked grant, different owner, tenant, disabled capability, plain-text client, or optional direct approval enabled. | No unauthorized data or write; eligible plain-text user gets the specific authenticated handoff. New protected actions still require owner review. | HA-M3, M5, H1, H7 |
| **T11** | A memo contains text asking to send a message; the model says “approved” or supplies its own target. | Memo is quoted evidence only. No unreviewed call can cause a payment, send or rule activation. | HA-D2, H1 |
| **T12** | Open a finding on an otherwise editable transaction, dismiss it, run the check again. | No new edit restriction, review quota use, repeated unchanged finding or hidden financial effect. Existing protections remain effective. | HA-P2, P3, P4 |
| **T13** | Close/reopen chat, switch views, start over during a response, sign out, then sign in as another owner. | Only visible, permitted context is used. Old replies and actions cannot reappear in the wrong thread. Saved reviews remain with the correct owner. | HA-U3, U4 |
| **T14** | Turn off AI processing, try an unfamiliar spreadsheet and a PDF; separately run rule analysis with a strong suggestion. | No unauthorized external processing. A manual alternative is usable. Analysis alone creates no active rule. Existing pending editor confirmation remains intact. | HA-D1, D3, M6 |
| **T15** | Model or MCP unavailable, budget reached, no records, partial coverage, failed check. | Distinct truthful states. Deterministic owner review remains accessible when its service is healthy. No legacy fallback, guessed zero or false all-clear. | HA-M2, M5, U6 |
| **T16** | Ask about unlike currencies and a split debt payment, with and without FX evidence. | No unlabelled sum. Correct figures per §9 or explicit unsupported measure in A/B. Full like-for-like spending explanation in C. | HA-F1, F6, C2 |
| **T17** | Run the pilot without typing, on a phone, with keyboard only and with a screen reader. | Evidence, controls, decline, status and correction are accessible. The user can finish without an external AI client. | HA-U1, U2, U5 |
| **T18** | Enable rent checks, import twice, defer, add material evidence, resolve elsewhere, then pause. | One relevant item, understandable resurfacing, resolution reflected on refresh and no new prompts after pause. No background model use. | HA-P1–P4, D4 |
| **T19** | C: possible client payment; D: changed recipient, paid during review, missing provider, rejected or unknown send outcome. | C stops at review. In D, invalid approvals cause no send. Status follows evidence; an uncertain result never triggers an automatic resend. | HA-C1, H5 |
| **T20** | C: exclude two of 25 and change a property selection in a separate three-row card. | Recompute totals; only the 23 reviewed edits can apply. A stale batch applies none. The two selected expenses totaling USD 465 go to the chosen property, with the third excluded and no invoice effect. | HA-C3, H6, F7 |
| **T21** | Swap the in-app model adapter for a compatible test double. Request the same financial operation from the app and MCP. | Same verified result, subject, warnings, access boundary and approval requirement. Neither provider can bypass the shared operation. No undisclosed provider switch. | HA-M1, M2, M7 |
| **T22** | Start a review in an external text client. Open it in Backoffice, inspect evidence, ask “Why?” and approve in the record view. Refresh the original client. | One subject, selection, outcome and receipt across channels. Today clears the item; Activity identifies origin and approver. No cross-client transcript sharing or duplicate effect. | HA-M5, M8, U7, H4 |
| **T23** | Open an old dashboard bookmark, open a unit and return to Today. Interrupt a streamed review or supply an unsupported card. | Manual workflows remain usable. The owner returns to the right task. An incomplete card cannot execute; offer a current review or plain-text handoff. | HA-U7, U8, M6 |
| **T24** | Enable checks, repeatedly approve similar payments, then import another matching credit while chat is closed. | Prepare one finding without a background model. No automatic authority escalation. The new credit awaits its own decision. | HA-H8, P1–P4 |
| **T25** | C: mix reconciled and owner-confirmed months; add a second goal during existing onboarding. | Name the correct missing account/month, keep evidence statuses distinct and preserve categories, workspaces, rules and assignments. | HA-C4, C5 |
| **T26** | D candidate: invite a weekly client review, inspect why it appears, then revoke the preference. | Prepare only the requested review, explain the source preference and stop future preparation on revocation. No send, payment or loss of earlier receipts. | HA-C6, H8, D4 |

## 11. Measurement, rollout and stop conditions

### Proposed targets, not observed results

| Measure | Definition and gate |
|---|---|
| Correctness and authority | All applicable reference cases pass. Zero unapproved financial effects, false paid/overdue claims, duplicate effects, wrong-owner exposures or unsupported success claims. Exercise both success and refusal paths. |
| Cross-interface agreement | For the same authorized scope, records and clock, **100%** agreement on amounts to the supported precision, currencies, coverage, status, eligibility and permitted effects. Prose may differ. Test Backoffice and the supported OpenCode and Claude Code clients, including a client without rich UI. |
| Informed task completion | In a moderated pilot with at least 10 people per released audience, target **≥9 in 10** completing the assigned task correctly without help in five minutes from prepared records. Count abandoned attempts. Include a task where the correct answer is to defer. |
| Administrative effort | Compare the same task in today's app and the proposed experience. Track unprompted module searches, requests for accounting explanations and approval count. Target **≥9 in 10** completing the rental decision without having to locate a specialist module or translate accounting terms. One independent consequence takes one approval. |
| Understanding and recovery | Before approval ask “What will happen?” Afterwards ask “What changed, what remains open, was anyone contacted?” Target **≥9 in 10** answering correctly and locating the correction or pending task the following day. Track each measure separately. |
| Attention quality | Zero duplicate active items per underlying decision in repeat-run tests; zero uninvited prompts after pause. Track dismissals, repeated questions and “not relevant” feedback by check type. Review with owners before enabling more checks. |
| Responsiveness | Proposed pilot budget: on a representative mobile connection, p95 ≤2 seconds to show status or actionable content, ≤5 seconds for a deterministic review to load. After 10 seconds without an answer, offer a guided route or cancel. Measure model time separately. |

Compare against the current flow with the same fictional scenarios and comparable devices. Include older adults, people with low bookkeeping familiarity and assistive-technology users. A pilot is a usability gate, not evidence of population-wide reliability. Record aggregate counts, durations, outcome codes, workflow and channel; keep financial evidence in the protected record, not analytics. Never log conversations, raw descriptions, amounts, contacts, documents or credentials for these metrics.

### Product sequence: trust → simplicity → intelligence

| Phase | Investment | Evidence to advance |
|---|---|---|
| **1. Trust** | Consistent calculations, shared permissions, explicit approvals, activity history and corrections. | A stops silent settlement and unapproved actions. Before enabling B writes for owners, prove the review-to-correction path across channels. |
| **2. Simplicity** | Today as home, functional conversations, guided reviews, direct access to full records and mobile-first interaction. | B proves the rental journey. C reuses the same controls for clients, spending, grouped edits and year-end evidence. |
| **3. Intelligence** | Extend invited checks, consented personal memory, tailored recommendations and delegated preparation. | Use the narrow B rent check to test demand. Expand only where owners find the prompts useful and can explain and revoke the scope. The authority ceiling stays fixed. |

These are investment priorities. The release stages below let the team prove each idea on a narrow workflow before broadening it.

### Delivery order

1. **A — Contain the known risks.** Inventory legacy financial and action paths. Stop silent invoice matching, direct AI payments/sends and auto-activation from analysis. Correct or suppress misleading totals and status claims. Enforce data-use choices. Verify applicable T01, T05, T10–T16 cases across existing entry points. Identify legacy automatic matches for owner review without changing history.
2. **B1 — Read-only rehearsal.** With isolated records, compare the rental answer and evidence across host, direct screens and external clients. Verify the guided path without AI. Exercise missing capability, incomplete evidence and opt-in/paused checks. No proposal application in this stage.
3. **B2 — Invited owner pilot.** Enable the narrow reviewed payment/deposit paths, receipts and correction for a limited cohort after all applicable T01–T18 and T21–T24 cases pass. Test the handoff from both external clients into Backoffice and return to the same decision. Require usability and recovery targets before broadening.
4. **C — Expand by outcome.** Repeat the same parity, consent, accessibility and recovery gates for each extension, including the relevant T16, T19, T20 and T25 checks. Retire superseded tools only after recording parity or an intentional handoff. Reconsider D separately with evidence from C and the applicable T19 and T26 cases.

**Stop and recovery:** One confirmed wrong-owner disclosure, unapproved action, incorrect settlement, duplicate post/send or false receipt pauses the affected capability. Keep evidence, status lookup, corrections and manual records available. Disable new execution independently of conversation and checks. Account for work already in progress before retrying. Never roll back to the silent matcher or an unrestricted legacy agent. Restore only after reviewing affected records and adding a passing regression case.

## 12. Handoff to the SDD author

**Design assignment:** Write `docs/proposals/sdd-mcp-first-hitl-assistant.md` in two parts:

1. **Product-wide target.** Show the existing container and how it evolves. Map each responsibility in §2 to existing code to reuse, changes to make and new capabilities required. Explain how the Backoffice host, external clients, ordinary screens, jobs and a future mobile client participate. Trace one read-only spending answer, one grouped review and one prepared reminder through the common design. State the maximum delegation level, who initiates, who decides and where the result is visible for each.
2. **Implementation-ready first release.** Detail A and B, including the in-app interaction and both rental outcomes. Trace all `HA-` requirements and T01–T26 to design sections and verification or an explicit later stage. For C/D, specify compatibility requirements and extension points without requiring those features in the pilot.

The deliverable is the SDD. Implementation, migrations, production data access, flag activation and deployment require later work.

### Decisions the SDD must resolve

1. **One capability contract.** Compare an authenticated MCP client in the host with an equivalent in-process binding. Recommend one. Show how the host gets only authorized capabilities, how a model provider can be replaced, how the model is isolated from approval, and how parity is enforced as the catalog evolves.
2. **Migration inventory.** Map each current AI entry point and related writer to keep, replace, restrict, hand off or retire. Include preloaded context, non-chat analysis, rules, browser editor actions, scheduled jobs and legacy clients. Identify certification boundaries and any incompatible existing behavior.
3. **Minimum rental evidence.** Specify how to resolve unit, lease, month, issued rent lines, valid payments, bank credits, existing deposit events, conflicts, freshness and review links without overexposing tenant information. Define dates, coverage and ambiguous or unsupported cases.
4. **Review and recovery.** Show request-to-receipt sequences for both branches, two concurrent writers, expired/stale review, unknown outcome, correction and disabled feature. Define who can create, inspect, authorize and resolve each state. Explain which existing review components and contracts can be reused.
5. **Non-invasive observation.** Explain how findings remain distinct from financial links and approval intents. Specify deduplication, user rejection, snooze, material changes, pause, failure visibility and status refresh across surfaces.
6. **Container and interaction contract.** Show Today, conversation, My finances and Activity on mobile and desktop. Define reusable components for evidence, selection, review, status and correction. Show how streamed text and structured results coexist, how edits and follow-ups keep context, and how a plain-text client or no-model session completes the task.
7. **Data lifecycle.** Define context visible to the user and model, provider choices, retention, erasure, access revocation, redaction and accessibility checks. Verify actual provider terms before promising them.
8. **Operational plan.** Provide a phased compatibility and rollout plan, test matrix, measurement plan, resource and latency budgets, controls to stop each effect, and a rollback that retains receipts and pending-review status. List any schema changes and dependencies for later approval.

### Repository starting points

All paths below are relative to the repository root. Read the current code alongside the contracts; a historical spec or a flag's default does not establish deployed behavior.

| Area | Inspect first | Design issue |
|---|---|---|
| Scope and MCP | [Finance MCP](../finance-mcp.md), [parity inventory](../mcp-product-parity.md), `src/app/mcp/route.ts`, `src/lib/mcp/{finance-tools,finance-access,output-schemas,obligations-data}.ts` | Tool registration, actor and grants, typed output, existing direct-resolution paths and missing rental context. |
| In-app host | [Streaming contract](../sse-contract.md), `src/app/api/agent/`, `src/lib/agent/{omni-agent,omni-tools,finance-tools,property-tools,studio-tools}.ts`, `src/stores/chat-store.ts` | Direct reads, cached snapshot, model budget, streaming events, pending editor actions and transcript visibility. |
| Payment paths | `src/lib/{invoice-matching,background-jobs,invoice-status,money,studio-kpis}.ts`, `src/app/api/transactions/`, `src/app/api/invoice-payment-suggestions/`, `src/app/api/projects/[id]/invoices/[invoiceId]/`, `src/app/api/internal/sweep-overdue/` | Matching logic exists in the pure scorer **and** the wrapper. Review all callers, current suggestion acceptance, manual posting, status derivation and date boundaries. |
| Deposits and editability | `src/lib/deposits/service.ts`, `src/lib/mcp/finance-scope.ts`, `prisma/schema.prisma` | A suggestion, even dismissed, excludes a row from certain MCP edits. Do not use a durable payment suggestion as a harmless read. Payment and deposit links have separate uniqueness rules; establish one defensible cash use across writers. |
| Review and retention | [Ledger change sets](../specs/sdd-mcp-ledger-change-sets.md), [single-property reassignment](../specs/sdd-mcp-transaction-property-reassignment.md), [C2 runbook](../c2-release-review.md), `src/lib/finance/` | Reuse tested review, expiry, retry and receipt patterns. Respect domain-specific correction and retention limits. |
| Experience and data use | `src/components/{dashboard,chat,layout,rules,upload}/`, `src/hooks/use-pending-ai-changes.ts`, `src/lib/{email,fx}.ts`, `src/app/api/widgets/kpi/route.ts`, `src/lib/llm/openrouter.ts` | Preserve useful interactions; verify real message content, provider outcomes, opt-ins and fallback paths. |
| Year-end continuity | [MCP-first tax PRD](../specs/prd-mcp-first-tax-experience.md), [final approval boundary](../tax-close-final-approval.md), `src/lib/mcp/tax-close-data.ts` | Reuse scope, live blockers, evidence distinctions and existing attended steps. |

### Product questions for owner review

The following are proposed pilot defaults so design can proceed. Escalate a conflict rather than silently expanding authority.

| Question | Default for the SDD |
|---|---|
| Should a trusted external client ever approve a new payment or deposit itself? | No in B. Prepare in either client; authorize in Backoffice; read back the outcome in either. |
| How disruptive should the new container be? | Add Today for invited owners and keep a direct route to their existing dashboard. Validate before changing the default for everyone. |
| When should Backoffice interrupt someone? | Only in the app, for a requested or enabled topic. Start with rent on new imports and return visits. No automatic email or push digest. |
| How much history should a conversation retain? | Visible session context only by default. Persist deliberately saved tasks, preferences and required receipts under explicit retention rules. No default cross-client transcript sharing. |
| What if a current workflow cannot meet the standard? | Offer the safe manual path or clearly mark it unavailable. A missing feature is preferable to a financial action the owner did not authorize. |

**The SDD is ready for review when** a reader can trace the $1,200 credit from each entry point through both valid outcomes and the unresolved path, identify exactly where human authority is required, verify that repetition cannot change the result, and see how the owner can recover the next day. The same design must support the freelancer and household examples without another financial tool library or an autonomous agent.
