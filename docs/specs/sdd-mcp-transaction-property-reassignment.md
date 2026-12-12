# SDD: Single-transaction property reassignment through MCP

**Status (2026-12-06):** Deployed and enabled (`MCP_FINANCE_PROPERTY_CHANGE_ENABLED=1` live). With `MCP_DIRECT_APPROVAL_ENABLED=1`, approval additionally supports a direct fallback channel when the client cannot elicit, and `discard_transaction_property_change` joins the toolset. Approval remains owner-driven (MCP elicitation prompt or browser review). This document is the design record and does not itself authorize further rollout — see the session handover for the live deploy ledger.

**Read first:** [parity inventory](../mcp-product-parity.md) (execution modes), [ledger change sets](sdd-mcp-ledger-change-sets.md) (C2 safeguards reused here), [finance MCP contract](../finance-mcp.md).

## 1. Problem and acceptance story

An authorized owner can set, change or clear a transaction's property (`Transaction.workspaceId`) in Backoffice. Through MCP they can't. `update_transaction` doesn't expose it, `create_transaction` can't set it, and the C2 change-set path ends at a browser-only approval page.

**Story:** "Rockbluff's Nov 2 $20 rent is on Business. Move it to Rockbluff." The assistant finds the row and shows the exact before/after. The user approves inside the MCP conversation, and the server applies exactly that change and nothing else. The assistant reads the row back and reports the result. If the row changed in the meantime, nothing is written and the user sees a fresh preview.

Capability parity does **not** mean the agent approves its own work. The approval must come from the user through a channel the model cannot fill in.

## 2. Current behavior (verified 2026-11-30)

| Item | App `PATCH /api/transactions/[id]` | MCP `update_transaction` |
|---|---|---|
| Property field | Accepted (`workspaceId`, set or `null`) | Not in `transactionFields` |
| Target check | Owned; **active status not checked** | n/a |
| Invoice / suggestion / bill rows | **Not blocked** | Blocked by `editableTransactionWhere` |
| Stale-state protection | None; plain `update` by ID | None (last write wins) |
| Side effect | Non-null reassignment fires `matchInvoicePayments` in the background. HIGH-confidence matches **auto-create an `InvoicePayment`**; MEDIUM creates suggestions. Clearing fires nothing. | n/a |
| Tax close | Active `AllocationLine.workspaceId` is independent of the source row and is **not** changed | n/a |
| Audit | None beyond `updatedAt` | None |

Implication: today a property edit in the app can silently attach the row to an invoice. MCP must not copy that behavior.

## 3. Scope

**In:** one transaction per operation; set to an owned active property/project, or clear. Owner role only; tenants denied.

**Out:** bulk, filters, category/other fields in the same operation, rows with any invoice payment, suggestion or bill linkage (including voided/dismissed), invoice matching, tax-close allocation changes, deletes, imports, account moves, automatic undo, final tax approval.

## 4. Contract

Two tools, both `finance:read` + `finance:write`, strict schemas, existing error wrapper.

| Tool | Input | Effect |
|---|---|---|
| `preview_transaction_property_change` | `{ transactionId, projectId: string \| null }` | Read-only apart from storing a short-lived intent. It loads the row under `editableTransactionWhere(userId)` and resolves the before and target project. It rejects no-ops, inactive or foreign targets and linked rows (same not-found text as the existing tools). It stores an immutable intent with the fingerprint and returns `{ intentId, expiresAt, before, after, sideEffects, closeImpact }`. |
| `apply_transaction_property_change` | `{ intentId }` | Gets user approval (§5), then applies the stored intent atomically (§6). It accepts no field values, user ID or `confirmed` flag. The patch comes only from the stored intent. |

`before`/`after`: `{ projectId, projectName }` plus account label, UTC date, signed decimal amount, currency and transaction ID. `sideEffects` is a fixed declaration: `"none: invoice matching is not run"`. `closeImpact` lists owned DRAFT closes that include the row, with its active allocation's property if there is one. That way the user sees when the source row and the close allocation will disagree after the change.

Intents reuse the C2 storage model (`LedgerChangeSet` with a new `payloadVersion`/kind, or a sibling table if review shows the shapes diverge). They expire after 10 minutes, are single-use, and count toward the C2 per-owner quota.

## 5. Approval

The server, not the model, must get the approval. In order of preference:

1. **Form elicitation** (`elicitation/create`, supported by `@modelcontextprotocol/sdk` 1.27.1). This applies when the client declares the `elicitation` capability. The server sends the rendered before/after and a single approve/decline choice, and `accept` with approve applies the change. Compliant clients show elicitation to the human, not the model. **Limit:** the server trusts the client host here. It can't prove that a human answered. Record `approvalChannel: "mcp_elicitation"` and the client name/version in the receipt.
2. **URL elicitation, or a Backoffice handoff**, when form elicitation is unavailable. The user approves the intent at `/transactions/property-changes/[intentId]` with a Clerk session, using the C2 Origin, no-store and digest rules. `apply_*` then returns `pending_approval` until the session approval commits, and the agent polls with a read tool.
3. **Never:** a tool argument, an agent-relayed "yes", or the OAuth grant alone.

**Open decision for the owner:** is client-mediated form elicitation an acceptable approval record for a single-row, side-effect-free property change? This trust boundary is weaker than C2's session approval. The proposal is to allow it only for this narrow operation (one row, no side effects, reversible by an equally narrow change) and to keep session approval for anything bulk or consequential.

## 6. Atomic apply

Use the C2 apply logic, narrowed to one row, in a Prisma interactive `Serializable` transaction with the production adapter:

1. Load the owned intent and check that it is pending, unexpired and single-use, and that its digest matches.
2. Re-resolve the target project: owned, active, and with the same name as at preview. A rename means a new preview.
3. Run `updateMany` with `id`, `accountId`, `updatedAt`, `workspaceId` (the before value), `date`, `amount`, `description` and `AND: [editableTransactionWhere(userId)]`, and set **only** `workspaceId`. Require `count === 1`, otherwise throw a stale error and roll everything back.
4. Mark the intent `APPLIED` with the server actor and time and `approvalChannel`. Retry only on `P2034`/`40001`/`40P01`, at most 3 attempts.
5. After commit, read back the row and return `{ status: "applied", before, after: <read-back>, receiptId }`. Don't call `matchInvoicePayments` or any other post-commit work.

## 7. Correction path

There is no automatic undo (same reasoning as C2: there's no monotonic revision across writers). To correct, the user runs a new preview → approve → apply with the receipt's `before.projectId` as the target. The receipt keeps the before value so this is one step. If the user then wants invoice matching, that is a separate, explicit action (not in this slice).

## 8. App alignment (separate change, needs its own review)

Move the app's property edit onto the same business operation for eligibility and active-target checks. Changing whether app reassignment triggers invoice matching is a product decision. Keep current app behavior until it has been decided; MCP declares and avoids the side effect regardless.

## 9. Verification before any release

| Area | Minimum coverage |
|---|---|
| Preview | Set, change, clear; no-op rejected; inactive, foreign or missing target; each linkage type; tenant denied; no ledger mutation. |
| Approval | Decline/cancel writes nothing; a client without elicitation gets the fallback; a forged `intentId` or one from another user is not found; expired or reused intents are rejected; no input field can supply the patch. |
| Apply | A concurrent edit to any fingerprinted field means no write and the intent stays pending; project renamed or deactivated means conflict; only `workspaceId` changes; no `InvoicePayment` or suggestion is created; allocations are unchanged; serialization retry. |
| Journey | Test account, both coding clients, with full set → correct-back round trip. Disabled flag means the tools are absent. |

Rollout, when separately authorized: decide on §5 → additive schema → deploy behind `MCP_FINANCE_PROPERTY_CHANGE_ENABLED` (default off) → test-account journey → enable. Update the parity inventory and `finance-mcp.md` when shipping.

## 10. Implementation record (local, unshipped)

- Owner decision (2026-11-30): MCP form elicitation is good enough approval for this narrow move only; browser-session approval remains for bulk/consequential actions. Recording: `approvalChannel` (`mcp_elicitation` or `browser`) plus eliciting client name/version on the receipt.
- Storage: sibling `PropertyChangeIntent` table (not `LedgerChangeSet` reuse), because the single-row project-only payload, 10-minute life, approval metadata and tax-close snapshot diverge from the C2 multi-row category+project shape. Quota still sums both tables (30 / 24h). Retention follows C2 (`purgeDeadline`): pending/discarded 30d, applied 12 months; no retired-marker or sweeper job yet — required before enabling.
- Elicitation on SDK 2.4: the installed `@modelcontextprotocol/server` is 2.4.0 (not 1.27.1). `apply_*` uses `ctx.mcpReq.elicitInput` (`elicitation/create`, `mode: 'form'`) with a `decision: approve|decline` schema; `accept` + `approve` applies, `decline`/`cancel` writes nothing, any capability/transport failure returns `pending_approval` with `reviewPath`. Polled via re-calling `apply_*` (already-applied returns the receipt without re-prompting). The 2026-07-28 `inputRequired` multi-round-trip path is not implemented; those clients take the browser fallback.
- Code: `src/lib/finance/property-changes/` (policy/service/browser-action), MCP registration in `src/lib/mcp/finance-tools.ts` gated by `MCP_FINANCE_PROPERTY_CHANGE_ENABLED === '1'`, browser page `/transactions/property-changes/[id]` + `/api/finance/property-changes/[id]/{apply,discard}` with the same Origin/no-store/digest rules, `closeImpact` from owned DRAFT closes walking the active `AllocationSet` lines.
- Verification (local): `pnpm test` (1,129 passed), `pnpm exec tsc --noEmit`, eslint on touched paths, `pnpm run build:capabilities` + `git diff --check`. Real-Postgres atomicity (`pnpm test:property-postgres`) and two-client elicitation journeys were not run (no disposable loopback PostgreSQL or elicitation-capable client available here); the Postgres suite is committed and must pass before any enable. The C2 parity-inventory test now enables the new flag and expects both tools plus the new page.
