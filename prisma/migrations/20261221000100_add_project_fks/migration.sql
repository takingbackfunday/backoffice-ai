ALTER TABLE "SecurityDepositEvent"
  ADD CONSTRAINT "SecurityDepositEvent_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "SecurityDepositEvent"
  VALIDATE CONSTRAINT "SecurityDepositEvent_projectId_fkey";

ALTER TABLE "TaxClose"
  ADD CONSTRAINT "TaxClose_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "TaxClose"
  VALIDATE CONSTRAINT "TaxClose_projectId_fkey";

ALTER TABLE "AllocationLine"
  ADD CONSTRAINT "AllocationLine_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "AllocationLine"
  VALIDATE CONSTRAINT "AllocationLine_projectId_fkey";

ALTER TABLE "Debt"
  ADD CONSTRAINT "Debt_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id")
  ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
ALTER TABLE "Debt"
  VALIDATE CONSTRAINT "Debt_projectId_fkey";

ALTER TABLE "DebtPaymentRule"
  ADD CONSTRAINT "DebtPaymentRule_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id")
  ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
ALTER TABLE "DebtPaymentRule"
  VALIDATE CONSTRAINT "DebtPaymentRule_projectId_fkey";

ALTER TABLE "EscrowEntry"
  ADD CONSTRAINT "EscrowEntry_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "EscrowEntry"
  VALIDATE CONSTRAINT "EscrowEntry_projectId_fkey";

ALTER TABLE "BalanceItem"
  ADD CONSTRAINT "BalanceItem_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id")
  ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
ALTER TABLE "BalanceItem"
  VALIDATE CONSTRAINT "BalanceItem_projectId_fkey";

ALTER TABLE "FixedAsset"
  ADD CONSTRAINT "FixedAsset_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "FixedAsset"
  VALIDATE CONSTRAINT "FixedAsset_projectId_fkey";

ALTER TABLE "MileageTrip"
  ADD CONSTRAINT "MileageTrip_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id")
  ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
ALTER TABLE "MileageTrip"
  VALIDATE CONSTRAINT "MileageTrip_projectId_fkey";

ALTER TABLE "RuleSuggestion"
  ADD CONSTRAINT "RuleSuggestion_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Project"("id")
  ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
ALTER TABLE "RuleSuggestion"
  VALIDATE CONSTRAINT "RuleSuggestion_workspaceId_fkey";

CREATE INDEX IF NOT EXISTS "AllocationLine_projectId_idx" ON "AllocationLine"("projectId");
CREATE INDEX IF NOT EXISTS "Debt_projectId_idx" ON "Debt"("projectId");
CREATE INDEX IF NOT EXISTS "DebtPaymentRule_projectId_idx" ON "DebtPaymentRule"("projectId");
CREATE INDEX IF NOT EXISTS "BalanceItem_projectId_idx" ON "BalanceItem"("projectId");
CREATE INDEX IF NOT EXISTS "RuleSuggestion_workspaceId_idx" ON "RuleSuggestion"("workspaceId");
