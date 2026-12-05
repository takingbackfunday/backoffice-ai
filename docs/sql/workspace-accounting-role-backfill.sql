-- Run once after adding Workspace.accountingRole and before enabling role edits.
-- Do not re-run after owners can explicitly choose STANDARD for a default project.
UPDATE "Project"
SET "accountingRole" = 'SHARED_OVERHEAD'
WHERE "isDefault" AND "accountingRole" = 'STANDARD';
