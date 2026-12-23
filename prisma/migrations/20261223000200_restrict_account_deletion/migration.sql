-- ImportBatch already restricts deletion. Replace the five cascading keys
-- atomically, then validate without holding exclusive locks during scans.
BEGIN;
ALTER TABLE "Transaction" DROP CONSTRAINT "Transaction_accountId_fkey",
  ADD CONSTRAINT "Transaction_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"(id) ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "BankPlaybook" DROP CONSTRAINT "BankPlaybook_accountId_fkey",
  ADD CONSTRAINT "BankPlaybook_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"(id) ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "EncryptedCredential" DROP CONSTRAINT "EncryptedCredential_accountId_fkey",
  ADD CONSTRAINT "EncryptedCredential_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"(id) ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "SyncJob" DROP CONSTRAINT "SyncJob_accountId_fkey",
  ADD CONSTRAINT "SyncJob_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"(id) ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "BankImportSession" DROP CONSTRAINT "BankImportSession_accountId_fkey",
  ADD CONSTRAINT "BankImportSession_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"(id) ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
COMMIT;

ALTER TABLE "Transaction" VALIDATE CONSTRAINT "Transaction_accountId_fkey";
ALTER TABLE "BankPlaybook" VALIDATE CONSTRAINT "BankPlaybook_accountId_fkey";
ALTER TABLE "EncryptedCredential" VALIDATE CONSTRAINT "EncryptedCredential_accountId_fkey";
ALTER TABLE "SyncJob" VALIDATE CONSTRAINT "SyncJob_accountId_fkey";
ALTER TABLE "BankImportSession" VALIDATE CONSTRAINT "BankImportSession_accountId_fkey";
