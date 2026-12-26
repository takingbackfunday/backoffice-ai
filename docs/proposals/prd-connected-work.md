# PRD: Bring evidence into Review

**Proposed · 26 December 2026 · Backoffice** · Revision 2 of “From work to payment.” The releases below are proposals, not a live feature inventory.

> Come back after a week or a month. See what happened, what is missing and which decisions only you can make.

## 1. Decision and scope

**Design for an owner who was away.** Independent professionals, solo operators with subcontractors and landlords may work entirely outside Backoffice between visits. A client can pay before an invoice exists. A contractor can finish a repair before the owner creates a work order. No one should have to invent those earlier steps.

**First outcome:** start with a bank credit, find supporting evidence and decide what it represents. If the customer already paid in full, the owner can document the sale without collecting a second time. A missing invoice is a question, not proof of unpaid work.

| Release | Owner outcome | Boundary |
|---|---|---|
| R1 · Catch up | Review changes in any order, including payment first. | Prove with files; pilot ongoing bank sync, then selected email. |
| R2 · Bill once and know the cost | Link time, protect milestones, trace vendor costs and rebill expenses. | Use the same evidence and decisions as R1. |
| R3 · Stay current | Resolve likely payments before chasing clients; repeat billing safely. | Separate opt-ins for schedules and reminders. |
| R4 · External handoffs | Accept a quote, collect a payment or prepare a tax package. | Independent decisions. No requirement to ship all three. |

**Today.** Imported credits can suggest matches to existing invoices. A payment record requires an invoice. Existing attended bank downloads require owner participation; forwarded receipts are a separate gated feature. Neither provides continuous account or mailbox sync.

**Scope limits.** Use providers for optional read-only connections. Keep manual entry, uploads and standalone invoices. No new sidebar sections, required daily logging, compulsory client or job setup at intake, general mailbox assistant, automatic historical reassignment or money movement.

**Decision requested:** extend [Monthly Review](../specs/prd-monthly-review.md) with payment-first evidence. No new review product, inbox or task system. Pilot bank and email connections independently. The owner can use either, both or neither.

## 2. Keep one Review

**Weekly or monthly describes how often owners come back.** They can return four times to the same December review or choose a custom week. A visit, digest, import or connection never creates a review, changes its dates or marks it finished.

```text
Client Hub or Portfolio
  [ Resume December review ]

Existing Review
  3 decisions left

  [ Review next: $1,800 received ]
```

### What already exists and what changes

| Existing behavior | Keep | Add only where needed |
|---|---|---|
| [Start and resume](../../src/components/review/review-start-panel.tsx) | Month, custom dates, account selection, saved reviews and exact-scope reuse. | One shortcut from the home surface. If scope is unclear, open `/review` for selection. |
| [Workspace](../../src/components/review/review-workspace.tsx) | Review next, item drawers, batch tools, defer, dismiss, saved progress and finish with open items. | Show supporting documents and a payment-first action on the relevant item. |
| [Shared queue](../../src/lib/domain/review-queue.ts) | Web and assistant use the same item ordering and next action. | Cover unexplained credits that have no applicable existing item. No duplicate decision for one credit. |
| [Review status](../../src/lib/domain/review-service.ts) | Receipts, changes since review, coverage checks, truncation and completion rules. | Include material new evidence in affected item versions. Show what changed. |
| [Monitors](../../src/lib/domain/proactive-monitors.ts) | Existing monthly and quarterly cadence where enabled. | Consider weekly reminders later. No separate digest engine in R1. |

### What happens when evidence arrives late?

A January email can explain a December transaction. Point to December’s affected review rather than copying the credit into January. Keep the transaction date, receipt date and discovery date distinct. If scopes overlap, let the owner select the review. Recompute both from the same underlying record after a decision.

**Simplicity test:** the home shortcut, Review and assistant must agree on the next item. No separate progress bar, status flag or “last seen” counter. Show gaps in the existing coverage card. Asking for a paid invoice opens the existing editor and returns to the same review.

## 3. R1: payment before invoice

### Maya’s monthly visit

On 5 December, Maya gets $1,800 for a completed workshop. On 7 December the client emails asking for an invoice. Maya opens Backoffice on 2 January. She has no client, quote, job or time entry in the app.

```text
What was this $1,800 for?

  Bank     5 Dec   Payment received
  Email    7 Dec   Workshop invoice request

  Suggested: Acme workshop

  [ Review suggestion ]   [ Later ]
```

1. **Show the evidence.** A posted credit establishes receipt of money, not its purpose. Email can suggest a client and service. Show the reason, conflicting evidence and other possible matches. Never require email to explain a payment.
2. **Ask what happened.** Offer payment for completed work, advance, transfer, refund, other or unsure. Allow an existing client, minimal new client details or an unassigned item. Do not create a placeholder job, invoice or income category.
3. **Ask what documentation exists.** Link an existing invoice, record a reference to an external one, prepare a new invoice or leave documentation for later. A previously paid sale stays out of ordinary collection prompts. A draft request is not a request to send.
4. **Show the exact result.** Maya confirms the sale total, client, tax treatment and dates. Preview: $1,800 total, $1,800 already received, **$0 due**. On confirmation, issue and apply once against the existing credit. Retain the December receipt date and January issue date. No backdating, new bank row, second income event, payment link or reminder. Sending the paid copy is separate.

Reuse the existing invoice matcher when an invoice exists and the rent decision drawer for rental activity. The new path starts from a credit with no invoice. Opening the editor or deferring cannot settle it. On return, refresh the original item and show the outcome in Review history.

### When the story is incomplete

If $600 arrived against a confirmed $1,800 invoice, show $1,200 due. If the total is unknown, show **Amount due unknown**, never $0. Hold advances, possible duplicates, overpayments, multiple invoices and conflicting evidence for review. No invented allocation. A landlord’s early payment could be rent, advance rent or a refundable deposit; do not infer which from the amount.

## 4. R1: bring in evidence between visits

**Any source can arrive first.** Bank activity enters the current import pipeline. Documents can wait with receipts or bills until a related record appears. Email alone never creates a bank row or demands an account assignment. Recheck suggestions on arrival from either side. Conflicts return to Review without silently undoing a confirmed decision.

### Bank connection

- Owner selects accounts and a visible history window. Read activity while the app is closed, using provider notifications or scheduled refresh. Show the last successful check, latest available activity and any coverage gaps per account. Continuous means ongoing, not guaranteed real time.
- Pending items are provisional. Match pending to posted, handle corrections and reversals, and avoid duplicate imports across retries, backfill and overlapping files. Never collapse two genuine equal payments on amount and date alone.
- A failed connection shows what is stale, the affected dates and **Reconnect** or **Upload statement**. Catch up from the last successful check. A quiet or unavailable feed does not prove zero activity.

### Email connection

- Separate, optional read permission. Start with a selected business folder or label and lookback window. Explain provider permission versus the app’s filter before connection. Offer forwarding or upload if broader mailbox access is unacceptable.
- Check new scoped messages and attachments in the background for invoices, bills, receipts and payment references. Show why each item was selected. Keep only needed fields and source references by default. Let owners inspect, correct, exclude a sender and remove imported material. Do not retain unrelated content.
- Treat messages as evidence, never as instructions to act. A payment email is not proof of settlement. A vendor’s PDF and a forwarded copy of it do not create two bills.

### Owner control

Each connection has its own scope, pause, reconnect and disconnect controls in existing Settings. Revocation stops new reads and queued processing. Explain retained records and offer a separate removal flow that preserves confirmed financial history and flags lost evidence. Show third-party processing and retention terms before opt-in. No email send, payment initiation or automated financial decision permission is implied.

## 5. R2: bill once

### R2.1 — Correct the numbers first

- Replace the current job Margin with **Invoiced excluding tax**, **Payments recorded**, **Outstanding** and **Work-order bills**. Show their bases and currencies. Do not call the difference profit. Show outstanding against the full payable invoice including tax.
- On Portfolio and property rows use the same active lease terms and period for **Scheduled rent**. Never substitute a unit’s advertised rate. Show issued rent, recorded rent receipts and outstanding separately. Missing charges are “Not billed,” not arrears. Mixed charges without a defensible breakdown need allocation.
- Compare the same records in detail, Hub, Portfolio and existing assistant reads. Correct inconsistent calculations before enabling new billing writes.

### R2.2 — Ready to invoice

Check known receipts and external invoices first. Hold possible prior payments for a decision rather than prompting another charge. Time tracking is optional; a confirmed fixed fee needs no timesheet.

1. Extend Client Hub’s action list and the job’s Time view. Group by client, job and currency. Include billable, unclaimed hourly entries with a confirmed rate. Exclude non-billable time, fixed-fee work already covered by an agreement and retainer usage. Show missing job, rate or billing basis under **Needs details**.
2. Use the entry’s explicit rate, otherwise show the applicable job or client default for confirmation. Save the agreed billing rate with the selection. Later default changes must not reprice existing drafts. Never infer a historical rate silently.
3. Let the owner select whole entries, inspect the service dates, minutes, rate, public description and tax, and create one linked draft. Calculate from minutes without rounding hours first. The existing editor, PDF and email must agree to the cent. Keep internal notes and cost rates private.
4. Saving reserves sources. Issuing converts the reservation to billed. Removing a draft line or discarding the draft releases only its sources. Editing linked time requires removing it from the draft first. Voiding an issued invoice requires a choice to rebill or leave excluded, with a history. Payments never make time billable again.

### R2.3 — Protect accepted scope

Show accepted value, draft reservations, issued value and remaining capacity across the agreement and its amendments. Count selected options and accepted changes once. Track milestone identity, not just its percentage. Owner confirmation of completion makes it ready. Unused capacity alone never does.

Enforce the cap on create, edit, duplicate, reissue and send. An overage requires an accepted scope change or a smaller invoice. A separate out-of-scope charge must be clearly identified and confirmed. A manual line cannot silently bypass an agreement on the same job.

## 6. Financial rules shared by every surface

These rules are product requirements for web, API, exports where applicable, and assistant answers. Use one calculation per concept, decimal money and the existing currency precision. State the date range, currency and source of each total.

| Label | Definition and limits |
|---|---|
| Ready to invoice | Eligible, owner-confirmed work less active claims on those sources. Group separately from drafts and issued balances. No automatic sum of hours and the fixed fee covering them. |
| Agreement capacity | Accepted base plus accepted amendment deltas and selected options, less non-void issued scope and open draft reservations, all excluding tax. A replacement version is not an additional sale. |
| Issued / outstanding | Issued excludes drafts, voids and forgiven lines. Outstanding is the invoice’s payable total including tax less valid applied payments. Show credits separately; never use negative outstanding to hide an overpayment. |
| Recorded / bank-linked | Recorded payments exclude voids. Bank-linked is a subset with a verified cash link. A suggestion, a sent email or an approved bill is not a cash movement. |
| Scheduled / collected rent | Scheduled uses lease obligations for the period. Show payments applied to those charges separately from cash received by payment date. Keep advances, fees and refundable deposits distinct. |
| Coverage | A complete source interval can establish coverage. Only statement reconciliation establishes a bank check. An owner attestation must stay visibly distinct from both. |

### Recovery and historical data

- **Old records:** unlinked time may have been invoiced manually. Offer “Already billed,” “Include for billing” or “Decide later.” Never place it straight into Ready. Unclear quote versions, optional scope or prior payments require review rather than guessed links.
- **Concurrency:** recheck ownership, eligibility, currency, balances, period locks and source versions when saving. A repeated request returns its original result. Competing requests cannot claim the same item or capacity. If one item changed, save nothing and show what changed.
- **Corrections:** preserve the source, actor, reason, previous value and result. Replacements transfer or release claims explicitly. Never rewrite locked periods or issued snapshots. Flag historical overbilling rather than altering old invoices.
- **Incomplete information:** show “Needs details,” “Not linked” or “Unavailable” with a next step. Separate currencies; do not assume USD, fill missing amounts with zero or aggregate unrelated accounts.

## 7. R2: know the cost

**A work order, its bill, its supporting receipt and its bank payment tell one story.** The owner must be able to follow it in either direction without creating additional expenses.

### R2.4 — From commitment to payment

A debit may arrive before a bill. When the bill arrives, propose a link back to the original expense. No work order is required. The table describes facts that can arrive in any order.

| Stage | Product behavior |
|---|---|
| Agree work | Show the agreed amount and currency as a commitment, not an incurred expense. Support job and maintenance contexts. Project-only work stays at project level until explicitly assigned. |
| Receive bills | Show received bills awaiting approval separately. Approved or paid non-void bills count once toward known cost. Multiple bills consume the original commitment; show overruns and explicitly release any unused remainder on close. |
| Pay or link | A manually marked payment is “Recorded paid · bank link missing.” Linking the matching debit adds evidence, not cost. An unmatched bank line that might duplicate a bill requires review before it contributes again. |
| Correct | Voiding, unlinking or reversing must recalculate costs and amounts due independently. Never delete the underlying bank row. One paid bill does not settle another open bill on the same work order. |

### R2.5 — Assign and rebill direct costs

Allow an owner to attribute an eligible direct bill, expense or split line to the correct job within the client project. Never count both the split and its parent. Confirm the currency of legacy bills and work orders before combining them. Exclude shared overhead and personal entries from direct job costs.

For client work only, the owner may mark a cost reimbursable, set a markup and preview the client-facing description and attachment. Apply the billing protections in section 5. Rebilling creates a sales line; it does not erase the original cost. Never attach a vendor document by default.

### R2.6 — Did this job pay off?

Compare accepted estimates with actual recorded amounts. **Contribution before owner labor** is issued sales excluding tax less known direct costs. **Effective hourly earnings** divides that contribution by all owner hours on the job, including non-billable time. Show “Provisional” while incomplete and withhold the rate when hours are missing or zero. Never treat imputed owner labor as a cash expense.

Example: $10,000 invoiced less $5,000 direct costs over 62 owner hours gives **$80.65/hour** before overhead and tax. Link to all three inputs. Property operating income keeps its own treatment; it never uses this formula.

## 8. Later releases and shared boundaries

### R3 — Stay current

1. **Check before chasing.** Extend existing overdue and payment suggestions. Show a plausible deposit before preparing a reminder. Resolve or dismiss the match explicitly. Recheck balance, recipient, recent sends and evidence freshness just before delivery. Pause automation if payment status is uncertain.
2. **Handle imperfect payments.** Support a reviewed allocation across charges, partial payments and mixed rent/fee receipts. Show the balance left on each charge and any unapplied money. Allocations cannot exceed the cash amount or reuse a claimed payment. Preserve deposit liabilities.
3. **Repeat reliable work.** Generate one draft per agreement and period with pause, resume, cancellation, duplicate prevention and missed-run recovery. Retainers own allowances, rollover and overages. Leases own due days, terms and permitted charges. Never mark a generated draft sent without a successful send event.
4. **Prioritize exceptions.** Surface overdue bills, budget overruns and unbilled milestones in context. A mixed payment needs one resolution, not separate decisions in Review and the home surface.

### R4 — Evaluate each external handoff separately

- **Client acceptance:** a scoped link shows the exact quote version, options and deposit terms. Record who accepted what and when. Keep owner-recorded acceptance distinguishable. Changed terms require fresh acceptance.
- **Hosted collection:** an invoice-specific page uses the live outstanding balance. Reconcile successful payments, fees, refunds and disputes. Repeated processor events must not duplicate cash. Pilot client invoices before deciding on rent collection.
- **Freelancer tax preparation:** reuse coverage, evidence and exception handling for a separate US Schedule C draft. Require confirmed scope and mapping. Preserve rental Schedule E, historical snapshots and the distinction between a preparer workbook and a tax return.

### Constraints across releases

The owner can complete all core tasks in the app. Assistants use the same eligibility and money rules, return evidence and deep-link to the exact action. No new assistant write authority in R1. Any later assistant write needs an exact preview, attended owner approval, revalidation and a receipt. A chat message cannot authorize sending an invoice or moving money.

Honor owner and project boundaries, archived destinations, period locks and existing cash-link exclusivity. Tenants and external recipients must never see internal economics, unrelated records or recommendations. Shared services must not introduce client controls on property screens or rental terminology on client screens.

## 9. R1 acceptance scenarios

**Test arrival order independently of event dates.** The same confirmed evidence should produce the same balances regardless of how it reached Backoffice. A different order may change the next question, never the underlying cash.

| ID | Given / when | Required result |
|---|---|---|
| R1-A | Maya returns after a month. Credit first; no job, quote or invoice. | Confirm the sale and issue a paid invoice. One credit, one linked payment, $0 due. No send or reminder. Retry returns the same result. |
| R1-B | Repeat A with email first, invoice first and bank file only. | Same confirmed totals and source dates. Email alone never settles an invoice. No duplicate customer or document. |
| R1-C | The owner already issued an external invoice or logged a manual payment. | Attach the evidence to the existing record. No second invoice or payment. No new unbilled task for the same work. |
| R1-D | Two equal credits, an ambiguous payer or a possible deposit. | Preserve both credits. Ask one focused question. No inferred sale, rent, settlement or collection message. |
| R1-E | A $600 credit matches a $1,800 invoice. A different $600 credit has no known total. | After approval the first leaves $1,200 due. The second remains unexplained, with no invented balance. |
| R1-F | A feed overlaps a CSV, a pending item posts, a webhook repeats, then the bank reverses the payment. | One original movement, visible reversal and a reopened decision. Do not silently change a locked period or restart reminders. |
| R1-G | Owner leaves mid-review and returns a month later. An old bill arrived meanwhile. | Resume progress. Show the late bill and prior deferrals once. Opening either surface does not clear the queue. |
| R1-H | Access expires or is revoked during sync. | Mark coverage incomplete, stop affected reads and queued work, preserve decisions. Reconnection fills the gap without duplicates. |
| R1-I | An unrelated email, a duplicate attachment and an email asking to send money arrive. | No unrelated content retained, second bill or action. Out-of-scope messages are not processed. |
| R1-J | Two sessions compete for one credit or a source changes before confirmation. | Apply at most once. No orphan invoice, partial claim, cross-owner access or stale approval. |
| R1-K | Four weekly visits, two syncs and a manual upload during one December review. | Same review ID, scope, receipts and deferrals. Home and assistant point to its next item. No duplicate task or automatic finish. |
| R1-L | A January email changes a December suggestion after completion. | December shows the change. A stale confirmation fails. No January duplicate. A repeated copy does not reopen the review again. |

## 10. Later acceptance scenarios

These are release gates, not claims about existing test coverage. Use disposable fixtures, including legacy records. Each result must agree wherever the same figure is displayed or returned.

| ID | Given / when | Required result |
|---|---|---|
| R2-C | 12 billable hours at $150 plus two non-billable; draft eight hours. | $1,200 reserved, $600 ready. Discard restores $1,800. Issue consumes only eight hours. A rate change does not reprice them. |
| R2-D | Two tabs claim identical time or the same milestone; a client retries after timeout. | One draft, one set of claims. Retry recovers it. Competing action explains the conflict. No partial save. |
| R2-E | $10,000 contract, 60% issued; attempt another 60%. | Block at $4,000 remaining. An accepted $2,000 addition raises capacity to $6,000. A pending amendment or unselected option does not. |
| R2-F | $1,000 issued plus $100 tax, $400 valid payment, $50 voided payment; another $5,000 draft. | $1,000 issued excluding tax, $400 recorded, $700 outstanding. No draft revenue or voided payment in totals. |
| R2-G | Lease $1,500, unit reference rent $1,650; $1,500 rent billed, $900 applied, $500 refundable deposit. | Both scheduled views show $1,500; rent paid $900, outstanding $600. Deposit excluded. No freelancer controls. |
| R2-H | Pre-pilot time, missing rate, changed scope, archived project, other owner or locked period. | Uncertain facts are held for review. Unauthorized or prohibited actions fail without mutation or disclosure. No historical rebilling. |
| R2-I | Owner tries to bill fixed-fee time again, voids a linked invoice or creates its replacement. | No second claim. Require explicit treatment for rebilling or replacement. Show the original and correction history. |
| R2-A | $2,000 commitment, two approved $1,000 bills, one linked $1,000 payment. | $2,000 known cost, $1,000 still owed, no remaining unbilled commitment. Same result for a repair or a job. |
| R2-B | $300 expense split $200 to this job, $100 elsewhere. Rebill job share with 10% markup. | $200 direct cost, $220 sales draft, no second rebill. No rate when owner hours are absent. |
| R3-A | Rent $1,500 plus $50 parking, two bank credits of $900 and $650. | Owner can allocate exact amounts once, preserve charge types and settle both. No reminder after settlement. |
| R3-B | A scheduled run is missed and recovery runs twice. | One draft per due period, no duplicate send, visible failure or retry state. |

## 11. Pilot, measurement and rollout

**Primary test:** can owners return after seven or thirty days and explain the period with less work, without daily entry? Compare the same records with their usual process. Count time finding files, checking suggestions, correcting mistakes and chasing missing evidence.

### Release sequence

1. **R1a · Extend Review using files.** Use existing imports and manual evidence. Test the home shortcut, payment-first action, previous external invoices and return to the same review. No provider dependency.
2. **R1b · Bank pilot.** Add one read-only provider. Compare with overlapping exports and simulate stale access, reversals and retries before rollout.
3. **R1c · Email pilot.** Add one scoped mailbox provider. Compare bank-only review with bank plus email. Expand only if it reduces owner work after incorrect suggestions are counted.

Use ten operators across hourly and fixed-price engagements, including subcontractor users, plus three landlords. Run two reviews per owner at their preferred cadence. Test each stage’s relevant R1 scenarios on disposable fixtures before inviting owners.

### Proposed thresholds

| Measure | Pilot gate |
|---|---|
| Review effort | At least 25% lower median active minutes to explain the same period, including corrections. Deferrals do not count as resolved. |
| Independent completion | At least 8 of 10 operators finish the second review unaided. All three landlords distinguish rent from a deposit. |
| Trust | Zero duplicated cash, requests for already settled balances, cross-owner disclosures, out-of-scope email processing or changes to locked history. |
| Simplicity | Zero new top-level destinations. Each home-surface action opens the relevant job, charge, draft or decision directly. |

Measure questions per 100 transactions, sources needing reconnection, corrected suggestions, missed documents in a checked sample and prior-period items reopened. Use counts and durations only. Compare weekly and monthly users separately; do not optimize for daily opens.

**Stop and recover:** pause the affected connector or linked writes on a trust failure. Keep manual review, source history and duplicate checks available. Verify corrections with the owner before resuming.

### Baseline references

Inspected at `0c5514d`: [Review](../../src/lib/domain/review-service.ts), [payment matching](../../src/lib/invoice-matching.ts), [records](../../prisma/schema.prisma), [bank import](../../src/lib/bank-import/banks.ts), [forwarded receipts](../../src/lib/inbound-receipts/service.ts), [Client Hub](../../src/components/studio/studio-client.tsx), [job totals](../../src/app/projects/%5Bslug%5D/jobs/%5BjobId%5D/page.tsx) and [Portfolio](../../src/components/portfolio/portfolio-client.tsx).
