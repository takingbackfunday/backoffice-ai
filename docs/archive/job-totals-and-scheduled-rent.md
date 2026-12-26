# Job totals and scheduled rent

**Archived · 26 December 2026.** The Connected Work proposal was retired. Only these two calculation corrections were implemented.

## Job detail

Group issued invoices by currency. Exclude drafts, void invoices, forgiven lines and void payments. Show invoiced sales excluding tax, payments recorded and outstanding including tax. Calculate outstanding per invoice so a credit on one cannot hide another's balance.

Show approved and paid work-order bills by count, with the recorded amounts on individual bills. Bills lack a currency field, so combining them into a cost or margin would be misleading.

**Check:** $1,000 of work plus $100 tax, $400 paid, a voided $50 payment and a $5,000 draft give $1,000 invoiced, $400 recorded and $700 outstanding.

## Scheduled monthly rent

Use the same lease per leased unit for the Portfolio headline, property row, property overview and assistant. Follow the unit ledger: select the latest start among `ACTIVE`, `EXPIRING_SOON` and `MONTH_TO_MONTH` leases. Keep currencies separate. Scheduled rent describes the lease rate, not a charge or a payment. Without issued charges, show “Not billed.”

**Check:** A unit advertised at $1,650 with a $1,500 lease contributes $1,500 in all three views, regardless of how much has been paid. A unit without a current lease contributes no advertised rent.
