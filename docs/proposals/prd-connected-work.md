# PRD: From work to payment

**Proposed · 25 December 2026 · Backoffice** · Product decisions for review. No release described here is implied to be live.

> Enter the work once. Know what you can bill, what you owe, what has been paid and what remains after direct costs.

## 1. Decision and scope

**Start with independent professionals who deliver client work themselves, sometimes with subcontractors.** They need to finish a billing cycle without reconciling a time log, a quote, vendor bills and a bank export by hand. Landlords benefit from the same payment and cost corrections, without inheriting a consultant’s workflow.

**First outcome:** a consultant can turn selected hours into one accurate draft, find it again and see exactly what remains unbilled. A fixed-price operator cannot accidentally invoice the same milestone twice. A landlord can distinguish scheduled rent from money received.

| Release | Owner outcome | Boundary |
|---|---|---|
| R1 · Bill once | Trust headline figures, invoice time, protect quote balances. | First pilot. One client, job and currency per linked draft. |
| R2 · Know the cost | Trace a vendor obligation to cash, rebill eligible expenses and compare estimate with outcome. | Expand after R1 correctness and usability gates. |
| R3 · Stay current | Resolve likely payments before chasing clients; repeat billing safely. | Separate opt-ins for schedules and reminders. |
| R4 · External handoffs | Accept a quote, collect a payment or prepare a tax package. | Independent decisions. No requirement to ship all three. |

**Why now.** The existing Client Hub already flags accepted quotes without an invoice, drafts and overdue invoices. Time entries have billable minutes and rates, but no invoice link. Job Margin sums unfiltered invoices less work-order bills. Portfolio’s headline uses lease rent while property rows use unit rent. These are specific gaps between existing screens.

**Scope limits.** No new top-level navigation, business-type switcher, team permissions, general ledger rebuild, payroll, CRM, bank-feed network or new portal account system. No automatic reassignment of historical activity. Existing standalone invoices and manual payments remain available.

**Decision requested:** approve R1 for design and pilot. R2–R4 describe the direction and constraints; they are not a delivery commitment.

## 2. The owner experience

**One place to start, one place to resolve each issue.** Keep the saved profile and the existing navigation. Add actions to surfaces owners already use. A second screen may link to a task, but it must not maintain a second copy of its status.

| Surface | What the owner sees | Primary action |
|---|---|---|
| Client Hub | Ready to invoice, drafts, overdue balances and potential payments. | Review one job, resume a draft or check a match. |
| Client → Job | Agreement, time, billing history, costs and linked evidence. | Open the record behind an amount. |
| Portfolio → Property | Scheduled rent, billed rent, receipts, unpaid charges, maintenance and vendor costs. | Open the lease, charge or repair. |
| Review | Uncertain assignments, ambiguous cash links, missing evidence and stale decisions. | Resolve, defer or return to source. |
| Tax Hub | Profile-appropriate evidence, coverage and exports. | Investigate a gap or inspect a draft. |

### A. Hourly consultant

Maya logs 12 client hours at $150/hour and two non-billable hours. Client Hub shows **$1,800 ready to invoice**. She selects eight hours, previews the dates and descriptions, then creates a $1,200 draft. The Hub shows **$600 ready** and a separate **$1,200 draft**. She can reopen it without reselecting time. Nothing is sent until she chooses Send.

### B. Solo operator using a subcontractor

Andre has a $10,000 contract and has invoiced 40%. The job shows $6,000 of unused agreement value, not $6,000 due today. He confirms the next milestone when delivered. A vendor’s agreed $2,000 work order, $2,000 bill and $2,000 bank debit ultimately explain one cost. He can see whether it is still owed and whether cash evidence is linked.

### C. Self-managing landlord

Jo sees $1,500 scheduled and $900 received against an issued $1,500 rent charge. The remaining $600 is visible on that charge. A refundable deposit stays separate. Opening a repair shows the same bill and bank-link behavior as Andre’s job, with no timesheets, milestones or retainer controls.

**Simplicity test:** a new owner can finish the relevant example from their home surface without opening Settings, learning another profile’s vocabulary or connecting an assistant. Personal users keep their current workflow.

## 3. R1 requirements: bill once

### R1.1 — Correct the numbers first

- Replace the current job Margin with **Invoiced excluding tax**, **Payments recorded**, **Outstanding** and **Work-order bills**. Show their bases and currencies. Do not call the difference profit. Show outstanding against the full payable invoice including tax.
- On Portfolio and property rows use the same active lease terms and period for **Scheduled rent**. Never substitute a unit’s advertised rate. Show issued rent, recorded rent receipts and outstanding separately. Missing charges are “Not billed,” not arrears. Mixed charges without a defensible breakdown need allocation.
- Compare the same records in detail, Hub, Portfolio and existing assistant reads. Correct inconsistent calculations before enabling new billing writes.

### R1.2 — Ready to invoice

1. Extend Client Hub’s action list and the job’s Time view. Group by client, job and currency. Include billable, unclaimed hourly entries with a confirmed rate. Exclude non-billable time, fixed-fee work already covered by an agreement and retainer usage. Show missing job, rate or billing basis under **Needs details**.
2. Use the entry’s explicit rate, otherwise show the applicable job or client default for confirmation. Save the agreed billing rate with the selection. Later default changes must not reprice existing drafts. Never infer a historical rate silently.
3. Let the owner select whole entries, inspect the service dates, minutes, rate, public description and tax, and create one linked draft. Calculate from minutes without rounding hours first. The existing editor, PDF and email must agree to the cent. Keep internal notes and cost rates private.
4. Saving reserves sources. Issuing converts the reservation to billed. Removing a draft line or discarding the draft releases only its sources. Editing linked time requires removing it from the draft first. Voiding an issued invoice requires a choice to rebill or leave excluded, with a history. Payments never make time billable again.

### R1.3 — Protect accepted scope

Show accepted value, draft reservations, issued value and remaining capacity across the agreement and its amendments. Count selected options and accepted changes once. Track milestone identity, not just its percentage. Owner confirmation of completion makes it ready. Unused capacity alone never does.

Enforce the cap on create, edit, duplicate, reissue and send. An overage requires an accepted scope change or a smaller invoice. A separate out-of-scope charge must be clearly identified and confirmed. A manual line cannot silently bypass an agreement on the same job.

## 4. Financial rules shared by every surface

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

## 5. R2 requirements: know the cost

**A work order, its bill, its supporting receipt and its bank payment tell one story.** The owner must be able to follow it in either direction without creating additional expenses.

### R2.1 — From commitment to payment

| Stage | Product behavior |
|---|---|
| Agree work | Show the agreed amount and currency as a commitment, not an incurred expense. Support job and maintenance contexts. Project-only work stays at project level until explicitly assigned. |
| Receive bills | Show received bills awaiting approval separately. Approved or paid non-void bills count once toward known cost. Multiple bills consume the original commitment; show overruns and explicitly release any unused remainder on close. |
| Pay or link | A manually marked payment is “Recorded paid · bank link missing.” Linking the matching debit adds evidence, not cost. An unmatched bank line that might duplicate a bill requires review before it contributes again. |
| Correct | Voiding, unlinking or reversing must recalculate costs and amounts due independently. Never delete the underlying bank row. One paid bill does not settle another open bill on the same work order. |

### R2.2 — Assign and rebill direct costs

Allow an owner to attribute an eligible direct bill, expense or split line to the correct job within the client project. Never count both the split and its parent. Confirm the currency of legacy bills and work orders before combining them. Exclude shared overhead and personal entries from direct job costs.

For client work only, the owner may mark a cost reimbursable, set a markup and preview the client-facing description and attachment. Apply R1’s billing protections. Rebilling creates a sales line; it does not erase the original cost. Never attach a vendor document by default.

### R2.3 — Did this job pay off?

Compare accepted estimates with actual recorded amounts. **Contribution before owner labor** is issued sales excluding tax less known direct costs. **Effective hourly earnings** divides that contribution by all owner hours on the job, including non-billable time. Show “Provisional” while incomplete and withhold the rate when hours are missing or zero. Never treat imputed owner labor as a cash expense.

Example: $10,000 invoiced less $5,000 direct costs over 62 owner hours gives **$80.65/hour** before overhead and tax. Link to all three inputs. Property operating income keeps its own treatment; it never uses this formula.

## 6. Later releases and shared boundaries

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

## 7. Acceptance scenarios

These are release gates, not claims about existing test coverage. Use disposable fixtures, including legacy records. Each result must agree wherever the same figure is displayed or returned.

| ID | Given / when | Required result |
|---|---|---|
| R1-A | 12 billable hours at $150 plus two non-billable; draft eight hours. | $1,200 reserved, $600 ready. Discard restores $1,800. Issue consumes only eight hours. A rate change does not reprice them. |
| R1-B | Two tabs claim identical time or the same milestone; a client retries after timeout. | One draft, one set of claims. Retry recovers it. Competing action explains the conflict. No partial save. |
| R1-C | $10,000 contract, 60% issued; attempt another 60%. | Block at $4,000 remaining. An accepted $2,000 addition raises capacity to $6,000. A pending amendment or unselected option does not. |
| R1-D | $1,000 issued plus $100 tax, $400 valid payment, $50 voided payment; another $5,000 draft. | $1,000 issued excluding tax, $400 recorded, $700 outstanding. No draft revenue or voided payment in totals. |
| R1-E | Lease $1,500, unit reference rent $1,650; $1,500 rent billed, $900 applied, $500 refundable deposit. | Both scheduled views show $1,500; rent paid $900, outstanding $600. Deposit excluded. No freelancer controls. |
| R1-F | Pre-pilot time, missing rate, changed scope, archived project, other owner or locked period. | Uncertain facts are held for review. Unauthorized or prohibited actions fail without mutation or disclosure. No historical rebilling. |
| R1-G | Owner tries to bill fixed-fee time again, voids a linked invoice or creates its replacement. | No second claim. Require explicit treatment for rebilling or replacement. Show the original and correction history. |
| R2-A | $2,000 commitment, two approved $1,000 bills, one linked $1,000 payment. | $2,000 known cost, $1,000 still owed, no remaining unbilled commitment. Same result for a repair or a job. |
| R2-B | $300 expense split $200 to this job, $100 elsewhere. Rebill job share with 10% markup. | $200 direct cost, $220 sales draft, no second rebill. No rate when owner hours are absent. |
| R3-A | Rent $1,500 plus $50 parking, two bank credits of $900 and $650. | Owner can allocate exact amounts once, preserve charge types and settle both. No reminder after settlement. |
| R3-B | A scheduled run is missed and recovery runs twice. | One draft per due period, no duplicate send, visible failure or retry state. |

## 8. Pilot, measurement and rollout

**Primary test:** can owners finish a second billing cycle faster, with no lost work or duplicate invoices? Use the same job mix for the baseline and pilot. Compare against the owner’s existing process, including spreadsheet time and corrections.

### Release sequence

1. **R1a · Read-only corrections.** Validate legacy records and compare old and new figures on disposable fixtures. Explain differences in the affected surfaces. Verify Personal, Property and Freelance navigation on desktop and mobile.
2. **R1b · Linked drafts.** Enable for a small owner cohort after R1 acceptance tests pass. Start with new time and confirmed agreements only. Keep standalone creation and existing drafts usable.
3. **R1c · Expand or revise.** Observe two billing cycles with ten operators, split between hourly and fixed-price work, including subcontractor users. Separately test the rent example with three landlords. Expand only if both correctness and usability gates pass.

### Proposed thresholds

| Measure | Pilot gate |
|---|---|
| Billing effort | At least 25% lower median time from identifying work to an accurate draft, including corrections, versus the matched baseline. |
| Independent completion | At least 8 of 10 operators finish the second cycle without staff help. All three landlords distinguish scheduled, received and owed in the test case. |
| Trust | Zero duplicate claims, unapproved overbilling, cross-owner disclosures, altered locked records or unexplained differences across surfaces. |
| Simplicity | Zero new top-level destinations. Each home-surface action opens the relevant job, charge, draft or decision directly. |

Record counts and elapsed time for eligible work viewed, draft saved, conflicts prevented, claims released, invoice issued and corrections. Track missing information separately from intentional exclusions. Keep names, descriptions, payment details and document contents out of analytics. Review every assisted or failed case; small pilot results are directional.

**Stop and recover:** disable new linked creation if a trust gate fails. Preserve existing drafts, source reservations and correction history; keep duplicate protections active on all remaining write paths. Reconcile affected records with the owner before resuming.

**Before R2:** validate whether retrieving bank evidence or assigning job costs consumes more owner time. Before R3, verify demand for timers versus recurring billing. Before R4, test willingness to pay for hosted collection and preparer handoff independently.

### Baseline references

Implementation inspected at `0c5514d`: [Client Hub](../../src/components/studio/studio-client.tsx), [time entry](../../src/components/projects/time-tracker.tsx), [job totals](../../src/app/projects/%5Bslug%5D/jobs/%5BjobId%5D/page.tsx), [quote conversion](../../src/app/api/projects/%5Bid%5D/quotes/%5BquoteId%5D/create-invoice/route.ts), [Portfolio](../../src/components/portfolio/portfolio-client.tsx), [KPIs](../../src/lib/studio-kpis.ts), [money](../../src/lib/money.ts) and [record definitions](../../prisma/schema.prisma). Related proposals: [review approvals](prd-m4-review-act.md) and [tax regimes](prd-rental-tax-close.md).
