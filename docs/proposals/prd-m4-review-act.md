# PRD: Monthly Review Act (M4)

**Proposed · 2026-12-24** · [Technical design](sdd-m4-review-act.md) · [M3 PRD](prd-m3-review-prepare.md) · [M3 SDD](sdd-m3-review-prepare.md) · [Composable Finance PRD](prd-composable-finance-mcp.md) · [Monthly Review MCP extension](../specs/monthly-review-mcp-extension.md)

**Product promise:** Approve the exact change once, in Backoffice. Then let the chat apply exactly that — nothing else, and nothing twice.

M3 added **Prepare**: `preview_review_decision` simulates one whole Monthly Review decision against live facts and saves nothing. M4 adds **Act**: a confirmation request the owner approves in Backoffice, then one apply through the same domain services the web uses, returning a structured receipt. The owner still decides in Backoffice; the chat now executes only the decision the owner already approved there.

## 1. Who decides what?

```text
Owner       Sets the goal. Approves the exact change in Backoffice.
Agent       Chooses the decision and target. Requests confirmation.
            Applies only after attended approval.
Backoffice  Computes the exact effect. Stores the approval.
            Revalidates everything. Applies once. Returns the receipt.
```

Reading, preparing, requesting, approving and applying are separate steps, not a session state. There is still **no required sequence** among the reads and the preview — the agent can read first, prepare second, or go straight to a known decision. The confirmation chain itself is inherent and cannot be skipped:

```text
Preview (read) ──> Request confirmation ──> Owner approves
                     (saves a pending         in Backoffice
                      request only)                |
                                                   v
Receipt <── Apply once, revalidate <── Server finds the
            (recheck everything)       approved, bound request
```

**A chat “yes” is not consent.** Saying “go ahead” to the agent, a model-supplied `confirmed: true`, possession of M3’s stateless `previewHash`, an elicitation prompt, or the legacy `MCP_DIRECT_APPROVAL_ENABLED` switch never authorizes an apply. Consent exists only when the owner approves the bound request in Backoffice with their normal signed-in app session. The agent cannot approve its own request, and no other client can consume it.

## 2. Why now?

M3 fixed *preparation*: the agent can show the exact effect before anyone makes it. But the owner must then re-create that exact decision by hand in the app drawer — re-finding the item, re-picking the target, re-checking the rows. That hand re-entry is where the remaining errors live:

- **Approving one thing, applying another.** A preview shown in chat and a drawer action taken minutes later (or by an agent acting on a summary) can silently diverge: a different row was edited, the group regrouped, a split appeared. M3 previewed honestly; nothing binds the eventual apply to what was previewed.
- **Retries are not safe today.** A dropped connection after the web applies a change leaves the agent unsure whether it happened. Re-sending with a fresh key could apply twice where the domain allows it, or fail confusingly where it does not. Disposition changes in particular record no receipt at all, so there is no stored outcome to return.
- **Eligibility can expire between preview and apply.** A period locks, a tax allocation activates, a row is split or linked, a tax close stops being draft. Any of these must stop the apply — with the owner told to preview and approve again — never be discovered after a partial write.

One attended confirmation, bound server-side to the exact preview and consumed atomically with the apply, removes the guessing and the double-apply risk. Its output is a bounded, structured receipt, identical in text and typed form, that matches the web action it mirrors.

## 3. What success looks like

Examples are illustrative. Personal, freelance and property owners should be able to use either path in their preferred client.

### A. Defer one decision, end to end

```text
"That Cleaning group — set it aside for later."
            |
   Known Ref from M2 (type, key, version)
            |
   preview_review_decision SET_DISPOSITION -> DEFERRED
            |
   "5 entries, USD -180.00. Currently Open.
    If applied: Later. Decisions left 2 -> 2,
    later 1 -> 2. Nothing is saved yet."
            |
   request_review_confirmation (same Ref + action)
            |
   "Approval requested for exactly this change.
    Review and approve it in Backoffice: [link]
    Nothing is applied yet."
            |
   Owner opens link, sees the same rows, counts
   and expiry, and approves in the app.
            |
   apply_review_decision (confirmation + idempotency key)
            |
   "Applied. Deferred 1 decision, 5 entries,
    USD -180.00. Decisions left 2. Receipt: [id]"
```

The agent never claims it was applied before the receipt exists, and the owner’s approval — not the chat conversation — is what the server checks.

### B. Categorize a whole group

```text
"These Coffee Shop entries are Groceries."
            |
   Whole item from Ref: 5 entries, USD -60.00
   Target category: Groceries (+ project, if asked)
            |
   preview, then request_review_confirmation
            |
   Owner approves in Backoffice.
   Approval card shows any rule conflicts for
   future imports, exactly as the preview did.
            |
   apply_review_decision CATEGORIZE
            |
   "All 5 entries categorized to Groceries.
    Decisions open 3 -> 2. Receipt: [id]
    No rule was saved. Future imports may
    still follow the conflicting rule."
```

Whole-item means whole-item, exactly as in M3: the server derives the rows from the fresh snapshot at apply time and refuses if that set no longer matches what was approved. Rule saving is a separate, later, opt-in step in the app — never bundled into this apply.

### C. When the honest answer is "not like this"

```text
Owner approves in Backoffice. Meanwhile the
owner edits one entry in the app drawer.
            |
   apply_review_decision
            |
   "This decision changed since you approved
    it. Preview and request it again.
    Nothing was applied."
```

And when the owner only says “yes, go ahead” in chat — without approving in Backoffice — the apply is refused as not approved. The agent explains the pending request and links to it; it never treats the chat answer as the approval.

## 4. Requirements

All are **release blockers for M4**. CAP-8 and CAP-9 from the [Composable Finance PRD](prd-composable-finance-mcp.md) apply unchanged, with CAP-9 extended by the [SDD](sdd-m4-review-act.md) §5 gate; the SDD defines the wire contracts, the confirmation binding, tests and rollback.

### M4 · Act on one Monthly Review decision

**CAP-15 · Apply the exact confirmed decision, once.** Given a review, one decision `Ref` (`itemType`, `itemKey`, `itemVersion`), one of M3’s two actions — whole-item `SET_DISPOSITION` (`DEFERRED` / `DISMISSED` / `OPEN`) and whole-item `CATEGORIZE` (`targetCategoryId`, optional `projectId` where the web atomic category+project change allows it) — and a confirmation the owner approved in Backoffice, apply it once through the existing domain services (`setReviewItem`, `commitCategoryGroup`) and return a structured receipt. Effect is `apply`; scope is `finance:read` + `finance:write`; tenant access is rejected. The separate default-off `MCP_REVIEW_APPLY_ENABLED=1` gate requires `MCP_REVIEW_HANDOFF_ENABLED`, `MCP_REVIEW_READS_ENABLED` and `MCP_REVIEW_PREPARE_ENABLED` — there is no apply without handoff, reads and prepare — and is enforced at both registration and execution. Turning it off removes only the two new tools: reads, previews, handoffs and receipt history keep working exactly as before.

**CAP-16 · Consent is attended and bound, or it does not count.** Approval is a server-side confirmation artifact issued after the owner approves the pending request in Backoffice (the “ticket”: one stored, server-verifiable record). It is bound to the owner, the OAuth client that requested it, the exact preview (the `Ref`, the action and resolved target IDs, every row’s version including split revisions, before/after counts and the rule summary), and a short expiry. Applying under a different owner, a different client, a different action or target, changed rows, an expired or rejected or already-used confirmation, or no confirmation at all is refused with no writes. Explicitly forbidden as consent, in M4 and forever unless a future design says otherwise: `confirmed: true`, M3’s stateless `previewHash` reused as a token, MCP elicitation (with or without a fallback), and the legacy `MCP_DIRECT_APPROVAL_ENABLED` switch. Confirming in chat is conversation, not approval.

**CAP-17 · Revalidate everything, or refuse.** Apply atomically consumes the confirmation, re-reads and locks, and rechecks scope, eligibility, period locks, splits, links, tax allocations, close state, destination eligibility and every feature gate against current facts — then applies through the domain services inside the same transaction as the consumption and the receipt. A preview that is not ready, a truncated (>10,000-record) check, a stale `Ref`, or any bound fact that changed since approval refuses the apply and changes nothing; the remedy is always a fresh preview and a fresh confirmation, never a silent substitution, a narrowed selection or an auto-retry with a new key. Disposition preserves any existing item note; note editing itself stays out of scope (below).

**CAP-18 · Retries are safe.** Every apply carries an idempotency key. Authorization (scopes, role, owner, gates, client binding) is checked before any replay is considered. An identical retry — same key, same confirmation, same decision and action, from the same client — returns the stored receipt without writing again, even if the confirmation has since been consumed or expired and even if the facts have since changed. The same key with different inputs conflicts and writes nothing. An uncertain outcome (a lost response, a concurrent duplicate) is resolved by retrying with the *same* key and the *same* inputs; the agent must never invent a new key to “make sure”.

**CAP-19 · Return the receipt; keep rules separate.** A successful apply returns a structured receipt: receipt ID, what was applied (action, targets, affected entry count, currency and signed total), before/after values, decision counts after, and the handoff to the decision. If the follow-up refresh fails, the receipt still reports the saved outcome — a lost refresh never becomes “not applied”. Disposition applies gain the auditable receipt the web disposition write does not today create (visible in the app’s receipt history; correcting it from MCP stays out of scope). Rule saving is never bundled into apply: no rule, rule offer or rule-change receipt is created by requesting or applying. Saving a rule for future imports remains a separate opt-in, post-receipt step in Backoffice, exactly as the web offer works today; a conflicting existing rule is shown on the approval card and in the receipt’s warnings, and future imports still follow that rule.

### Locked scope for v1

```text
In    SET_DISPOSITION (whole item)       one Ref per call
      CATEGORIZE (whole item,             request -> app approval
        optional projectId)               -> apply once -> receipt
      attended Backoffice approval        idempotent retries

Out   ASSIGN-only decisions (incl.        RENT_CREDIT decisions
        explicit project clear)           rule offers / rule saving
      selectedTransactionIds subsets      note editing
      multi-item batches                  finishing / reopening a review
      elicitation or direct approval      correcting an apply from MCP
```

`CATEGORIZE` with `projectId` is the existing web atomic category+project change, applied whole-item. It is not a standalone assignment action: omitting `projectId` leaves assignments untouched, and clearing an assignment remains the deferred `ASSIGN` slice. `ASSIGN` (including explicit clear), `RENT_CREDIT`, subsets and batches are deferred slices (below), not smuggled into M4.

### Both milestones (unchanged)

**CAP-8 · Protect owner control.** Check access on every call. Apply needs `finance:read` + `finance:write` — a read-only connection can discover the tools and prepare, but cannot request or apply; a write-only grant cannot proceed either (`canUseFinance` still requires `finance:read`). Tenant access is rejected at registration and execution alike. Names, notes and bank descriptions are data, never instructions: text inside a row, label or note can never create, approve or alter a confirmation.

**CAP-9 · Prove quality before rollout.** Run the same synthetic cases in OpenCode and Claude Code, now including the approval, changed-fact, replay and cross-client journeys in the [SDD](sdd-m4-review-act.md) §5. Verify apply results against the corresponding web actions on identical disposable fixtures, and prove exactly-once under concurrency. Measure response size and server work independently. Add no production usage counters.

## 5. When the answer is uncertain

- **Facts changed at any hop:** Stop. A change between preview and request, request and approval, or approval and apply surfaces as stale at the next hop; the approval card and the apply both recompute live. Tell the owner to preview and request afresh; never re-pin to a replacement item, a regrouped singleton or a different version, and never consume the old confirmation.
- **Approval missing, declined, expired or used:** Say which, plainly: not approved yet (link the pending request), declined in Backoffice, expired (preview and request again), or already used (the receipt from that use is the outcome; retrying with the same key returns it). A foreign confirmation ID masks like a foreign record.
- **Wrong client:** A confirmation requested by one connected client cannot be applied from another. The agent says confirmation must be requested from the client that will apply it — it never shops the confirmation across connections.
- **Outcome uncertain:** If the apply response was lost, retry with the identical key, confirmation and inputs. The stored receipt comes back; a second write never happens. Never retry with a new key after an uncertain outcome.
- **Gate off:** Explain that Act is disabled and offer only working reads, previews and handoffs. Turning `MCP_REVIEW_APPLY_ENABLED` off leaves the M3 contract (132 tools), receipt history and any already-applied changes intact; pending requests simply expire unused. A historical receipt proves an apply happened — never that a new one is allowed.
- **Blocked or truncated:** Where M3 would preview not-ready (locked, split, linked, personal line, active allocation, closed period, over 500 entries, truncated check), M4 refuses earlier and writes nothing: no confirmation is created for a not-ready preview, and no apply proceeds on truncated or stale state. The app path, where the owner can select a subset or resolve the blocker, is linked instead.

## 6. Release decisions

**M4 exit:** The M1/M2/M3 checks still pass (catalog, 30 discovery questions, four Review journeys, six Prepare journeys). The new journeys in the [SDD](sdd-m4-review-act.md) pass in both clients: disposition and whole-item categorize (category-only and with project) end to end, chat-only “yes” refused, changed-fact refusal with fresh-confirmation recovery, replay and same-key conflict, cross-client and expired/declined refusals, and read-only/tenant/gate-off authority. Apply counts, rows and receipts agree with the corresponding web actions on identical disposable fixtures; exactly one write and one receipt occur under concurrent duplicate applies. The catalog grows from 132 to 134 tools (75 read / 59 write); no tool count, schema or scope regresses.

M4 is gated by `MCP_REVIEW_HANDOFF_ENABLED=1`, `MCP_REVIEW_READS_ENABLED=1`, `MCP_REVIEW_PREPARE_ENABLED=1` and a proposed, default-off `MCP_REVIEW_APPLY_ENABLED=1`, exactly as M3 layered on M2. Pending confirmations expire on their own short clock; turning Act off needs no data reversal — applied receipts remain audit history.

**Future decisions, outside this release:**

```text
M4.x  Widen      ASSIGN-only (incl. clear), RENT_CREDIT,
                 subsets, batches — each a separate slice
                 with its own preview + confirmation contract.

M4.y  Rules      MCP rule saving as a separate opt-in step
                 after a receipt, preserving the app's
                 pending / declined / saved state.

M4.z  Correct    Receipt correction/reversal from MCP,
                 incl. dispositions — separate design.
```

Each needs a separate decision. M4 adds no Review write beyond the two locked actions, no generic execution tool, no elicitation or direct-approval path, no stored preview-as-consent, new OAuth scope, automatic rule saving or apply fallback. The deep link opens the approval card; it is navigation, never consent.
