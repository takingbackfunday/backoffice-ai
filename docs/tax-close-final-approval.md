# Rental final approval pilot

Final approval is off by default. Enable `TAX_CLOSE_FINAL_APPROVAL_ENABLED=1` in a pilot deployment only after validating the flow on a disposable, reconciled rental fixture. Set `NEXT_PUBLIC_APP_URL` to the pilot's exact application origin. No schema change is required.

1. In the tax-close screen, load the bank-to-tax report. The readiness panel lists blockers. No approval is offered while any blocker remains.
2. For an eligible report, review the scope, statement status, bridge, attribution, and totals. Check the confirmation and choose **Approve and freeze final handoff**.
3. Reload and review if the app reports a conflict. The server recalculates readiness and the preview hash before saving, and the stored final snapshot records the approving user and creation time. Repeat approval of the same current preview returns the existing snapshot.
4. Load **Snapshots** and use the final snapshot's workbook. The content hash identifies the reviewed payload; it is not a hash of the workbook bytes.

MCP and the generic freeze endpoint remain draft-only. The pilot is Schedule E, cash basis, single currency. All account months require reconciled statement evidence references; coverage waivers and deposit substantiation are not implemented. The readiness check does not validate the contents of a referenced document or prepare a return.
