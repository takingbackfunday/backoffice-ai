# PRD: Composable Finance MCP

**Proposed · 2026-12-24** · [Technical design](sdd-composable-finance-mcp.md) · [Assessment](mcp-architecture-assessment.md)

**Product promise:** Ask a short question, get a short answer. Ask how we know, and the agent can show the exact records behind it.

One Backoffice connection should work for both a text-only assistant and an agent that can plan, run code and inspect several sources at once. Monthly Review is the first pilot.

## 1. Who decides what?

```text
Owner       Sets the goal. Approves material changes.
Agent       Chooses the right questions and tools.
Backoffice  Computes the facts. Enforces the rules.
```

The agent can choose among three kinds of tools. There is **no required sequence**.

```text
                    Agent
                      |
       +--------------+--------------+
       |              |              |
    Guidance       Evidence       Actions
       |              |              |
    Summary        Records        Proposals
    Next step      Reasons        Changes
    Warnings       Totals         Receipts
       |              |              |
       +--------------+--------------+
                      |
             One finance engine
```

**Guidance is optional.** An agent can follow a recommendation, investigate a different issue or check the records directly. It must still respect evidence limits, permissions and owner decisions.

Actions already exist across finance. **Monthly Review starts with guidance and evidence only.** Preparing a change and applying one are later decisions.

## 2. Why now?

The [assessment](mcp-architecture-assessment.md) found three problems:

- **Finding the right read.** Searching OpenCode for “P&L” returned only `create_direct_bill`. Its description mentioned P&L to explain an exclusion. Search rank isn't evidence that a write ran.
- **Too much detail.** A synthetic review of 250 entries in one group returned 182 KB. An illustrative status response needed 3.7 KB. At 10,000 entries, the current full result reached 7.1 MB.
- **Unclear effects.** One `preview` stores an intent. One `propose` saves nothing. Owners and agents need to know the effect before a call.

The 128-tool catalog already has useful specialists. Keep one `/mcp` connection. Make those tools easier to find, combine and verify.

## 3. What success looks like

Examples are illustrative. Personal, freelance and property owners should be able to use either path in their preferred client.

### A. Quick answer

```text
"Did I finish November?"
            |
      Review known? -- No --> Find matches
            |                 Ask if ambiguous
           Yes                      |
            |<---- Confirmed scope -+
            |
       Read live status
            |
   "It's back in progress.
    Last reviewed December 3.
    2 decisions open. 1 for later.
    1 statement needs checking."
```

Stop there. No transaction history or editor choices are needed.

### B. Independent investigation

```text
"Why is Cleaning still on the list?"

  Decisions                 Statement evidence
      |                             |
  Exact group                       |
      |                             |
  3 entries, USD -180.00            |
      |                             |
      +-------------+---------------+
                    |
        Explain the two issues
```

The agent can inspect these sources in parallel. With a current group reference it can go straight to the three entries. It can check that the amounts add up and show the owner which rows it checked.

The owner sees why the group needs a category **and** why categorizing it won't fix a statement mismatch. The agent can offer a link to the exact decision. Reading it changes nothing.

### C. The same principle across finance

- “What's outstanding?” Start with invoices for money owed to me, bills for money I owe. Clarify if necessary.
- “Show my profit and loss.” Find the right statement set and preview it. Bank movement includes transfers and answers a different question.
- “Why is this rental close blocked?” Use the workflow summary or inspect a known period directly. A saved checklist cannot overrule live evidence.

## 4. Requirements

All nine are **release blockers for their milestone**. The [SDD](sdd-composable-finance-mcp.md) defines the wire contracts, tests and rollback.

### M1 · Discover across the entire catalog

**CAP-1 · Find a safe starting point.** Use the owner's words in the right read's description. Distinguish common lookalikes: saved rules vs historical changes, imports vs coverage, and bank activity vs earnings. A question about facts must not require creating anything.

**CAP-2 · Respect agent choice.** Support direct, sequential and independent parallel reads. Return usable text as well as structured results for new tools. A client without interactive prompts must still be able to inspect evidence. Never infer intelligence or permission from a client name.

**CAP-3 · Keep contracts predictable.** Every enabled tool has one workflow home. Describe whether it reads, simulates, saves a proposal or changes records. Identify the approval path separately. Existing names, callers, feature gates and reconnect behavior keep working.

### M2 · Understand Monthly Review

Keep the four existing Review reads. Extend one and add **three**. The third lets an agent verify group membership without fetching the full review or guessing from merchant names.

```text
Find a review       list_reviews          extended
Check progress      get_review_status     new
See decisions       list_review_items     new
Verify one group    get_review_item       new
```

**CAP-4 · Choose the right scope.** `list_reviews({})` keeps its existing behavior. With both dates supplied, show overlapping reviews, dates, account sets and reasons for suggestions. Disambiguate same-name accounts. Never merge scopes or create a review. An archived or quiet account can still matter.

**CAP-5 · Tell the truth about completion.** Show saved and current status, when last reviewed, when evaluated, and what remains. Separate transactions, decisions and statement evidence. Distinguish finished with open items from finished cleanly. A change indicator alone cannot tell us what caused the change.

**CAP-6 · Browse decisions.** Show open decisions by default, 20 per page, at most 50. Later and dismissed are separate. One merchant group counts once, with its entry count and signed total. Keep the next decision accessible even when a statement needs attention. For a partial check, recommend narrowing the scope first.

**CAP-7 · Verify exact evidence.** Given the review, item type, key and version, return that item's entries, 25 per page, at most 100. Show currency, group total and whether more rows exist. A partial page is never the entire group or an approval selection.

### Both milestones

**CAP-8 · Protect owner control.** Check access on every call. A client feature is not permission. Write permission is not owner consent. Names, notes and bank descriptions are data, never instructions. Keep the pilot read-only, including when access fails or a prompt is unavailable.

**CAP-9 · Prove quality before rollout.** Run the same synthetic cases in OpenCode and Claude Code. Measure correctness, response size and server work independently. Add no production usage counters.

## 5. When the answer is uncertain

- **Changed while reading:** Stop joining inconsistent results. Restart the affected read if the facts, filters or page size change. If changes continue, offer the app instead of looping.
- **Over 10,000 entries:** Label the check partial. Recommend a narrower scope. Never report an all-clear, even if no visible decisions remain.
- **Missing or conflicting statements:** Show what is unknown. If coverage checks are off, say so rather than claiming a file is missing. Observed dates do not establish reconciliation. A covered interval may reflect owner attestation.
- **Several currencies:** Show separate totals. Preserve signs and distinguish expense magnitudes from net amounts. Never invent an exchange rate.
- **Unavailable feature:** Explain what could not be verified. Offer only working handoffs. A historical receipt does not prove an action is still allowed.

## 6. Release decisions

**M1 exit:** The full inventory and legacy contract checks pass. For the SDD's 30 questions, each client takes at least 27 correct first steps. Zero attempted writes on information requests. Zero unsafe financial conclusions.

**M2 exit:** Repeat the M1 checks. Both clients must also pass the SDD's four Review journeys: quick answer, ambiguous scope, direct evidence and parallel verification. Results agree with the web on identical facts. The one-account, 10,000-entry status fixture stays below 8,000 UTF-8 bytes for the complete RPC `result`. Check repeated-page cost separately.

The pilot requires `MCP_REVIEW_HANDOFF_ENABLED=1` and a proposed, default-off `MCP_REVIEW_READS_ENABLED=1`. Turning the extension off restores the prior four-tool contract.

**Future decisions, outside this release:**

```text
M3  Prepare   Simulate without saving.
              Owner reviews the exact change in the app.

M4  Act       Require trusted confirmation of that change.
              Recheck eligibility. Apply once. Return receipt.
```

Each needs a separate decision. The pilot adds no Review writes, generic execution tool, raw database access, new OAuth scopes or automatic rule saving.
