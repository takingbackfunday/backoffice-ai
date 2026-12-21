-- Rename oddball scalar columns
ALTER TABLE "TimeEntry" RENAME COLUMN "workspaceId" TO "projectId";
ALTER TABLE "Receipt" RENAME COLUMN "workspaceId" TO "projectId";
ALTER TABLE "WorkOrder" RENAME COLUMN "workspaceId" TO "projectId";
ALTER TABLE "RuleSuggestion" RENAME COLUMN "workspaceId" TO "projectId";

-- Rename array / derived columns
ALTER TABLE "OverheadProrationPolicy" RENAME COLUMN "targetWorkspaceIds" TO "targetProjectIds";
ALTER TABLE "AllocationSet" RENAME COLUMN "derivedWorkspaceId" TO "derivedProjectId";
ALTER TABLE "FinancialStatementSet" RENAME COLUMN "personalWorkspaceIds" TO "personalProjectIds";

-- Rename FK constraints to match Prisma naming
ALTER TABLE "TimeEntry" RENAME CONSTRAINT "TimeEntry_workspaceId_fkey" TO "TimeEntry_projectId_fkey";
ALTER TABLE "Receipt" RENAME CONSTRAINT "Receipt_workspaceId_fkey" TO "Receipt_projectId_fkey";
ALTER TABLE "WorkOrder" RENAME CONSTRAINT "WorkOrder_workspaceId_fkey" TO "WorkOrder_projectId_fkey";
ALTER TABLE "RuleSuggestion" RENAME CONSTRAINT "RuleSuggestion_workspaceId_fkey" TO "RuleSuggestion_projectId_fkey";

-- Rename indexes to match Prisma naming
ALTER INDEX "TimeEntry_workspaceId_idx" RENAME TO "TimeEntry_projectId_idx";
ALTER INDEX "Receipt_workspaceId_idx" RENAME TO "Receipt_projectId_idx";
ALTER INDEX "WorkOrder_workspaceId_idx" RENAME TO "WorkOrder_projectId_idx";
ALTER INDEX "RuleSuggestion_workspaceId_idx" RENAME TO "RuleSuggestion_projectId_idx";
