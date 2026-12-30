# Bank-to-Books — start here

Backoffice helps an owner bring in a month of bank activity once, investigate exceptions
without repeating work, and show an accountant what supports the figures.
The workflow connects Bank Accounts, Upload, Transactions, Monthly Review, receipts,
Tax Close, Financial Statements and the accountant workbook. It starts with files.
Native bank connections are a separate, paused design.

## Resume in a few minutes

1. Read [repository guidance](../../CLAUDE.md) and check `git status --short --branch --untracked-files=all`.
2. Read this guide and [STATUS](STATUS.md). Confirm the owner's objective and the current boundaries.
3. Read [ROADMAP](ROADMAP.md). The approved direction there controls sequence; its rows are not a delivery sequence.
4. Look up only the relevant [decisions](DECISIONS.md) and the contract below.
5. Check the implementation and tests for the selected path. Stop if evidence or authority is missing.

The current owner request governs actions. Past approvals, checklists, proposal language,
release instructions and a passing test do not authorize the next step.
Preserve dirty and untracked work; no blanket staging, cleaning, stashing or resetting.
**Work by outcome** ([EXEC-3](DECISIONS.md#execution-policy)). Within the owner's
scope, handle routine implementation, in-scope fixes, verification, synthetic
database cleanup and release preparation together. Respect narrower instructions
such as “review only” or “stop before staging”. Apply existing migrations only
on an isolated test target. Use `execution_agent` as the primary implementation
subagent. Parallelize disjoint scopes, use a non-author adversary and a separate
verifier, and share only relevant source and synthetic test context. The lead
integrates results and updates these documents at milestones.

Bring material UX trade-offs to the owner one at a time. Preserve settled accounting
rules and stop on unexpected correctness or safety blockers. New persistent schema,
real data or credentials, flags, external providers, live P0 checks and native
connections remain separately gated. Follow [Git workflow](../../CLAUDE.md#git-workflow)
for pushes and deployment. Approval for one outcome does not start the next.

## Which document answers my question?

| Question | Authority |
|---|---|
| What exists, what was actually verified, and where must I stop? | [STATUS](STATUS.md) |
| What requirements remain, and what do they depend on? | [ROADMAP](ROADMAP.md) |
| What did the owner settle, and what is still a default or open? | [DECISIONS](DECISIONS.md) |
| How is P0 operational verification planned and evidenced? | [P0 operational verification plan](P0-OPERATIONAL-VERIFICATION.md) — see [STATUS](STATUS.md) for current gate approvals |
| What should the owner be able to do? | [Product requirements and acceptance scenarios](../proposals/prd-bank-to-books.md) |
| Where are the implementation rules? | The feature contract below. The `proposals/` path is historical; read its scope and date. |

## Find the technical contract

| Feature | Read only this scope |
|---|---|
| C1 receipts, C2 deletion, C3 partial transfers; M1–M5 in place | [Increment 1 §§2–5](../proposals/sdd-bank-to-books.md) |
| F1–F4 captured CSV evidence, comparison, correction and return visits | [Automatic bank check §§4–9 and §11 regression cases](../proposals/sdd-bank-to-books-increment-2.md) |
| R1a split filters and R1b saved views | [Transaction views §§3, 6–7](../proposals/sdd-bank-to-books-r1a.md) |
| R2a proposal/write guards, reader parity and rollback | [Movement matches §§4–8](../proposals/sdd-bank-to-books-r2a.md) |
| H2a split withholding and business-only scope | [Accountant export §§3–5](../proposals/sdd-bank-to-books-h2a.md) |
| B1–B2 and feed I1–I2, including reverse file overlap | [Revised Phase 0 Port §§1–5](../proposals/sdd-bank-connections-actual-port.md); PRD §5 owns outcomes |
| R3 Payee rules and import checks | [Saved rules](../specs/sdd-mcp-saved-rules.md#shared-evaluation-and-app-behavior) and [PRD §6](../proposals/prd-bank-to-books.md) |
| R4 Rules Health and R5 Payee rules in Monthly Review (backlog) | [PRD scenarios](../proposals/prd-bank-to-books.md#rules-backlog) and [SDD §8](../proposals/sdd-bank-to-books.md#8-rules-backlog) |
| H1 expense evidence | [Interim statements §9](../specs/sdd-interim-financial-statements.md#9-app-surface) and [PRD §7](../proposals/prd-bank-to-books.md) |
| R2 owner UI, H2b, S1–S2 | [PRD §§6–8](../proposals/prd-bank-to-books.md); do not infer a finished design from a prerequisite |

Related contracts: [Bank Accounts](../specs/sdd-bank-account-management.md),
[Monthly Review](../specs/prd-monthly-review.md), [finance MCP](../finance-mcp.md).
Attended [browser file import](../bank-import/SDD-agent-bank-import.md) is a fallback.
For that work consult the private context specified in `CLAUDE.md`; request a sanitized
summary if unavailable. Never publish it or use it to override the Port.

For storage or operations use [migrations](../migrations.md), [role stop rules](../source-statement-roles.md#bank-to-books-stop-rules),
[erasure](../source-statement-evidence-purge.md) and [flags](../feature-flags.md).
Never use production-derived tests or production `db push`. Keep secrets out of all artifacts and agent context.
Local historical evidence, if present under `docs/archive/bank-to-books/`, is optional.
Consult it only for a specific disputed fact; never follow its task lists or force-add it.

## Close the session

The lead replaces stale state in STATUS: baseline, evidence date, checks actually run,
limits, blockers, authorization and next action. Update ROADMAP on scope/completion changes,
DECISIONS on material decisions and the owning PRD/SDD on contract changes. Validate links.
Keep release rehearsals, migrations or incidents in separate records only when exceptional.
End with a short prompt like this, not another standalone handover:

```text
Continue Bank-to-Books from the root of the backoffice-ai repository.
Read CLAUDE.md, then docs/bank-to-books/README.md and STATUS.md.
Read ROADMAP.md if choosing work; consult only relevant decisions and specs.
Today's objective: [insert objective and scope].
Follow the documented boundaries, preserve existing work and update living docs at closeout.
```
