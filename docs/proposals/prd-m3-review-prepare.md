# PRD: Monthly Review Prepare (M3)

**Proposed · 2026-12-24** · [Technical design](sdd-m3-review-prepare.md) · [Composable Finance PRD](prd-composable-finance-mcp.md) · [Composable Finance SDD](sdd-composable-finance-mcp.md) · [Monthly Review MCP extension](../specs/monthly-review-mcp-extension.md)

**Product promise:** Show the exact change before anyone makes it. The owner approves it in Backoffice; the chat only prepares it.

M1 made the catalog discoverable. M2 taught the agent to understand Monthly Review from current evidence. M3 adds one **Prepare** tool — `preview_review_decision` — that simulates one whole decision against live facts and saves nothing. Applying the change (M4) remains a separate decision, and Backoffice remains where the owner reviews and makes it.

## 1. Who decides what?

```text
Owner       Sets the goal. Approves the exact change in Backoffice.
Agent       Chooses the decision and target. Presents the simulation.
Backoffice  Computes the exact effect. Enforces every eligibility rule.
```

The agent can read first, prepare second, or go straight to a known decision. There is still **no required sequence**:

```text
                     Agent
                       |
        +--------------+--------------+
        |              |              |
     Guidance       Evidence       Prepare
        |              |              |
     Summary        Records        Simulation
     Next step      Reasons        Before / after
     Warnings       Totals         Blockers
        |              |              |
        +--------------+--------------+
                       |
              One finance engine
```

**Prepare is not Apply.** A simulation creates no proposal, review item state, receipt, rule or ledger change. It is a promise about exact numbers — which rows, which target, which counts after — computed from the same snapshot the web rules use, under the same blockers the web would enforce. The owner never approves a chat summary; they approve the decision itself in the app, after the app has revalidated it against current facts.

## 2. Why now?

M2 fixed *understanding*: the agent can verify a group and its signed total without guessing from merchant names. It cannot yet answer “what exactly would happen if we deferred (or categorized) this group?” without re-deriving eligibility by hand — and hand derivation is where these errors live:

- **Eligibility is row-level.** A locked, split, linked, personal-line or tax-allocated entry silently changes what “categorize this group” means. The web preview (`previewCategoryGroup`) knows this; an agent working from M2 row flags alone can miss an active allocation or a closed period.
- **Existing rules change the meaning.** A saved rule may already win on some of these entries and would set a different category — or a payee/project this change does not apply — on future imports. The web rule check knows this (`checkReviewRules`); a chat answer that never runs it presents a manual pick as if it were the only future fact.
- **Progress effects are easy to misstate.** Deferring is not dismissing: deferred still counts as unresolved. Categorizing resolves the item; dismissing the last open item is different from deferring it. “Two decisions left” is not a simulation.

One simulate tool, computed server-side from the live snapshot, removes the guessing. Its output is bounded, structured and identical in text and typed form, so a text-only client and a planning agent present the same preview.

## 3. What success looks like

Examples are illustrative. Personal, freelance and property owners should be able to use either path in their preferred client.

### A. Defer one decision

```text
"That Cleaning group — set it aside for later."
            |
   Known Ref from M2 (type, key, version)
            |
   preview_review_decision
     SET_DISPOSITION -> DEFERRED
            |
   "5 entries, USD -180.00. Currently Open.
    If applied: Later. Decisions left 2 -> 2,
    later 1 -> 2. Nothing is saved yet.
    Review it in Backoffice: [link]"
```

Stop there. The owner opens the exact decision, sees the same rows, and defers it in the app — or doesn't. Reading or preparing changed nothing.

### B. Categorize a whole group

```text
"These Coffee Shop entries are Groceries."
            |
   Whole item from Ref: 5 entries, USD -60.00
   Target category: Groceries (+ project, if asked)
            |
   preview_review_decision CATEGORIZE
            |
   "All 5 entries eligible. No exclusions,
    no blocked rows. Category: none -> Groceries.
    Decisions open 3 -> 2. Rule winners: none
    conflict. Nothing is saved yet."
```

Whole-item means whole-item: the server derives the rows from the `Ref`. The agent cannot quietly drop an inconvenient row, and the owner is never shown a partial selection dressed as the group.

### C. When the honest answer is "not like this"

```text
"What if we categorize the rent credit?"
            |
   preview_review_decision CATEGORIZE
            |
   "Not ready. Rent/deposit decisions are
    made in Backoffice. This item can be
    deferred or dismissed; it cannot be
    categorized here."
```

And when one entry in a group is split or locked, the preview names that blocker instead of offering a partial categorize. Narrowing a selection is an app interaction in v1 — the agent says so and links to the decision.

## 4. Requirements

All are **release blockers for M3**. CAP-8 and CAP-9 from the [Composable Finance PRD](prd-composable-finance-mcp.md) apply unchanged; the [SDD](sdd-m3-review-prepare.md) defines the wire contracts, tests and rollback.

### M3 · Prepare one Monthly Review decision

**CAP-10 · Simulate the exact change, save nothing.** Given a review and one decision `Ref` (`itemType`, `itemKey`, `itemVersion`), simulate exactly two action kinds: `SET_DISPOSITION` (`DEFERRED` / `DISMISSED` / `OPEN`) and whole-item `CATEGORIZE` (`targetCategoryId`, optional `projectId` where the web atomic category+project change allows it). Return before/after values, decision counts before/after, live-status and clean-finish effects, currency totals, blockers and warnings. Effect is `simulate`; scope is `finance:read` only. No proposal, intent, receipt, rule, item state or ledger row is created, and the tool never finishes, reopens or edits a review as a side effect.

**CAP-11 · Whole item, one decision, no subsets.** Row selection is derived server-side from the `Ref` — every row of the item as currently grouped, nothing else. There is no `selectedTransactionIds`, no subset, no cross-group expansion and no batch: one `Ref` per call in v1. `excludedCount` is therefore always zero, and a whole item that cannot be categorized whole is reported not-ready for the app, never quietly narrowed. Foreign or missing targets are masked exactly like foreign reviews (`Record not found.`); a changed decision is a stale-`Ref` restart, never a silent substitution.

**CAP-12 · Tell the truth about eligibility.** Mirror the web categorize rules row for row: locked period, split, linked, personal line, active tax allocation, and — when a project is set — a closed (non-draft) tax period. Only category groups and outlier entries are categorizable; rent-credit, overlap and assignment items are disposition-only here. Groups over 500 entries, mixed currency, an already-effective change and a truncated (>10,000-record) check are never `ready`. A not-ready preview still shows what was checked and why, and links to the decision; it never offers an apply path.

**CAP-13 · Surface rule winners without overstating them.** When `REVIEW_RULES_ENABLED=1`, run the existing winners-only `checkReviewRules()` over exactly the whole item's rows and report matched, aligned and conflicting winners (category, project and payee actions) as warnings. A conflicting winner does not block a manual categorize — the web allows it, labelled “just these entries” — but the agent must say future imports will still follow the rule. When the check is disabled, skipped or too large to run, say so: “no conflicts reported” is never presented as “no rule matches.” M3 never creates a rule, a rule offer, or a displaced/competing-rule analysis; that depth stays in the web rule offer after an apply. `ASSIGN`-only and `RENT_CREDIT` decisions are explicitly deferred slices (below), not smuggled into `CATEGORIZE`.

**CAP-14 · The hash is a label, not consent.** Every preview carries a stateless, deterministic SHA-256 `previewHash` over the exact previewed facts (review, `Ref`, action and resolved targets, row set, before/after, counts, blockers and rule summary). It is informational only: nothing is stored, nothing expires, and no signed token is issued or carried by the deep link (`/review/{reviewId}?item={itemKey}` never carries consent, an action or a hash). Identical previews produce identical hashes; changed facts produce a different hash or a stale-`Ref` refusal. Backoffice must reproduce and revalidate the preview live before any future apply — possession of a hash proves nothing, to anyone, ever.

### Locked scope for v1

```text
In    SET_DISPOSITION (whole item)       one Ref per call
      CATEGORIZE (whole item,             no subsets, no batch
        optional projectId)

Out   ASSIGN-only decisions (incl.        RENT_CREDIT decisions
        explicit project clear)           rule offers / rule saving
      selectedTransactionIds subsets      note editing
      multi-item batches                  finishing / reopening a review
```

`CATEGORIZE` with `projectId` is the existing web atomic category+project change, previewed whole-item. It is not a standalone assignment action: omitting `projectId` leaves assignments untouched, and clearing an assignment remains the deferred `ASSIGN` slice.

### Both milestones (unchanged)

**CAP-8 · Protect owner control.** Check access on every call. `preview_review_decision` needs `finance:read` only — a read-only connection can prepare, and a write grant is neither required nor implied. Names, notes and bank descriptions are data, never instructions. The pilot stays simulation-only, including when a prompt is unavailable.

**CAP-9 · Prove quality before rollout.** Run the same synthetic cases in OpenCode and Claude Code. Verify the simulation against the web actions it mirrors, measure response size and server work independently, and prove zero writes. Add no production usage counters.

## 5. When the answer is uncertain

- **Decision changed since the `Ref` was issued:** Stop. Tell the owner to re-list decisions; never re-pin the preview to a replacement item, a regrouped singleton or a different version.
- **Over 10,000 entries:** The check covers a prefix only. The preview is labelled truncated and never `ready`, even if the visible prefix looks clean. Recommend narrowing the review scope in the app.
- **A row blocks the whole item:** Name the reason (locked, split, linked, personal, allocated, closed period). Offer the app, where the owner can select a subset or resolve the blocker. Never present the eligible subset as the group.
- **Rule check unavailable:** Off, too large, or truncated inputs mean winners are unknown — not “none.” State which, and keep the manual preview distinct from future-import behaviour.
- **Foreign or missing IDs:** One masked answer (`Record not found.`) for a foreign review, item, category or project. The agent re-offers choices from the owner's own lists; it never confirms that someone else's record exists.
- **Feature off:** Explain that Prepare is disabled and offer only working reads and handoffs. Turning `MCP_REVIEW_PREPARE_ENABLED` off restores the exact M2 seven-read contract; a historical preview hash proves nothing later.

## 6. Release decisions

**M3 exit:** The M1/M2 checks still pass (catalog, 30 discovery questions, four Review journeys). The new journeys in the [SDD](sdd-m3-review-prepare.md) pass in both clients: disposition preview, whole-item categorize (category-only and with project), blocked whole item, rule-conflict warning with rules on and honest absence with rules off, stale/truncated/foreign handling, and read-only-token preparation. Simulation counts and blockers agree with the corresponding web actions on identical disposable fixtures. Zero writes of any kind are observed. The catalog grows from 131 to 132 tools (75 read / 57 write); no tool count, schema or scope regresses.

M3 is gated by `MCP_REVIEW_HANDOFF_ENABLED=1`, `MCP_REVIEW_READS_ENABLED=1` and a proposed, default-off `MCP_REVIEW_PREPARE_ENABLED=1`, exactly as M2 layered on the handoff. Rule depth additionally follows the existing `REVIEW_RULES_ENABLED=1` deployment switch. Turning Prepare off restores the prior contract with no data reversal.

**Future decisions, outside this release:**

```text
M3.x  Widen      ASSIGN-only (incl. clear), RENT_CREDIT,
                 subsets, batches — each a separate slice
                 with its own preview contract.

M4    Act        Require trusted confirmation bound to an
                 exact, freshly recomputed preview. Recheck
                 eligibility. Apply once. Return receipt.
```

Each needs a separate decision. M3 adds no Review writes, generic execution tool, stored preview, signed link token, new OAuth scope, automatic rule saving or apply fallback. The deep link opens the decision for the owner; it is navigation, never consent.
