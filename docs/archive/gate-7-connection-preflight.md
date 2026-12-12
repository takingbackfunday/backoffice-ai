# Gate 7: verify the existing MCP connection

> **Superseded (2026-12-05):** the isolated Gate 7 pilot ceremony was skipped by owner decision; Phase 1 shipped behind feature flags after a rehearsed production migration and green CI. This note is kept for historical context and should not be executed.

The v305 GMAS role-review pilot is authorized but has not run. This note proposes a way to unblock preflight; it is not approval to deploy a diagnostic, change the OAuth connection, or enable either pilot tool.

## Use an existing operator check if available

Use a supported read-only check only if it ties a request from the **current** `backoffice` connection to the credentials Backoffice actually verified. Confirm the expected Clerk owner and approved OAuth client, the active access-token **ID**, and effective `finance:read` without `finance:write`. Confirm the verified token is for the production MCP resource. A Clerk user record, OAuth app configuration, connection status, successful finance read, or list of issued tokens does not establish which token the connection is using. Do not probe with a write, open a credential store, copy a bearer token, or reconnect.

OpenCode's documented MCP status API reports connection state, not the verified token binding. The exposed Backoffice catalog and resource list provide no identity diagnostic. No existing supported check that establishes the full binding has been identified.

## If there is no existing check: review a diagnostic separately

Use the existing `/mcp` route and have a request through the current connection report its **own** verified metadata. Base it on the same request-local Clerk verification result used by the pilot gate, never caller-supplied identity, token, or scope fields. Keep the diagnostic separate from pilot approval so it works while both pilot tools are off. Prefer these limits:

- Off by default; short-lived, owner- and client-allowlisted, with empty input. Independently verify the intended owner and approved client before making it available. Reuse the normal finance role checks.
- Expose only the verified owner ID, client ID, access-token ID, and effective read/write scope status through the same authenticated connection. Reject missing, unauthenticated, expired, revoked, or wrong-audience credentials. Never return the bearer or refresh token, full claims, headers, or finance data. Keep output out of persistent transcripts and logs; use `no-store` and an operator-controlled transient path.
- Test with synthetic identities and scopes first: hidden when off or expired; denied for a different owner, client, or audience; accurate for read-only and write-capable tokens without any write call; a rotated token cannot satisfy an approval bound to the old ID. Confirm both pilot tools remain off during diagnostic preflight. No schema change or new OAuth grant is needed for this design.

The pilot is not unblocked until a trusted check verifies the exact connection. Revalidate the saved GMAS draft and exact account set only after that check, then follow the original role-review-only authorization and cleanup. If metadata is missing, the client differs, write scope is present, or the token rotates, stop. Do not configure or run warning replay.
