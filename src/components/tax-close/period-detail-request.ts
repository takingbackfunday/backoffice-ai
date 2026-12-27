/**
 * Sequencing guard for period-detail fetches in `ReconciliationSection`.
 *
 * Periods can be changed faster than the network answers: without a guard,
 * a slow response for period A landing after the user already picked period
 * B would overwrite B's panel (or clear its loading state) with A's data.
 * Each `begin()` supersedes the previous request — aborting its fetch — and
 * only the latest sequence may apply its result. `isCurrent` additionally
 * verifies the returned detail's `periodId`, so a mismatched payload can
 * never be shown under another period's heading even if a response is
 * replayed or misrouted.
 */
export class PeriodDetailRequestTracker {
  private latest = 0
  private controller: AbortController | null = null

  begin(): { sequence: number; signal: AbortSignal } {
    this.controller?.abort()
    const controller = new AbortController()
    this.controller = controller
    this.latest += 1
    return { sequence: this.latest, signal: controller.signal }
  }

  isCurrent(sequence: number, detailPeriodId?: string, expectedPeriodId?: string): boolean {
    if (sequence !== this.latest) return false
    return detailPeriodId === undefined || expectedPeriodId === undefined || detailPeriodId === expectedPeriodId
  }

  /** Supersede any in-flight request (e.g. on unmount) so its result is dropped. */
  invalidate(): void {
    this.controller?.abort()
    this.controller = null
    this.latest += 1
  }
}
