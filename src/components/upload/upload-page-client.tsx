'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import { ReviewRefSchema } from '@/lib/domain/review-schemas'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Header } from '@/components/layout/header'
import { CsvDropzone } from '@/components/upload/csv-dropzone'
import { ColumnMapper } from '@/components/upload/column-mapper'
import { AssignmentUpgrade, type AssignmentContext } from '@/components/assignment-upgrade'
import { ActiveSessionBanner } from '@/components/bank-import/active-session-banner'
import { BankImportButton } from '@/components/bank-import/bank-import-button'
import { useUploadStore } from '@/stores/upload-store'
import { resetUploadDropzone } from '@/stores/upload-dropzone-store'
import { OnboardingBanner } from '@/components/onboarding/onboarding-banner'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useBankImportHandoff } from '@/components/upload/hooks/use-bank-import-handoff'
import { discardBankImportSession } from '@/lib/bank-import/discard'
import { OriginalFileDialog } from './original-file-dialog'
import { activeAccountDestinations, resolveActiveAccountId } from './account-destinations'
import { classifyImportEvidence, committedOutcomeMessage, importOutcomeMessage } from './import-outcome'
import { ReconciliationNotices } from './reconciliation-notices'
import type { UploadFile } from '@/types'

interface BackgroundJob {
  id: string
  type: string
  status: string
  attempts: number
  lastError: string | null
  createdAt: string
  completedAt: string | null
}

const JOB_TYPE_LABELS: Record<string, string> = {
  'invoice-matching': 'Invoice matching',
  'receipt-matching': 'Receipt matching',
  'rules-agent': 'Categorization',
  'proactive-monitor': 'Proactive monitor',
}

const NO_JOB_IDS: string[] = []

function formatJobStatus(job: BackgroundJob): string {
  if (job.status === 'DONE') return 'Complete'
  if (job.status === 'FAILED') return 'Failed'
  if (job.status === 'SKIPPED') return 'Skipped'
  if (job.status === 'RUNNING') return 'Running...'
  return 'Queued'
}

interface Account {
  id: string
  name: string
  currency: string
  type?: string
  archivedAt?: string | Date | null
  institution: { name: string }
}

const STEPS = [
  { key: 'upload', label: 'Upload' },
  { key: 'map & import', label: 'Map & import' },
] as const

type DisplayStep = typeof STEPS[number]['key']

function toDisplayStep(step: string): DisplayStep {
  if (step === 'map-columns' || step === 'preview' || step === 'done') return 'map & import'
  return step as DisplayStep
}

export function UploadPageClient({ initialAccounts, onboarding, bankImportId, bankImportEnabled, initialAccountId, assignments,
  reviewId, reviewLabel, reviewEnabled, sidebar, returnTo }: {
  sidebar: ReactNode
  reviewId?: string
  reviewLabel?: string
  reviewEnabled?: boolean
  assignments?: AssignmentContext
  initialAccounts?: Account[]
  onboarding?: boolean
  bankImportId?: string
  bankImportEnabled?: boolean
  /** Deep-link from a statement blocker: preselect this account for the import. */
  initialAccountId?: string
  /** Already validated by `safeReturnTo` on the server page; rendered only when present. */
  returnTo?: string
}) {
  const router = useRouter()
  const [opening, setOpening] = useState(false)
  const [handoffError, setHandoffError] = useState('')
  const step = useUploadStore((s) => s.step)
  const lastImport = useUploadStore((s) => s.lastImport)
  const reset = useUploadStore((s) => s.reset)
  const setAccountId = useUploadStore((s) => s.setAccountId)
  const [accounts, setAccounts] = useState<Account[]>(() => activeAccountDestinations(initialAccounts ?? []))
  const [loadingAccounts, setLoadingAccounts] = useState(!initialAccounts)
  const [recentJobs, setRecentJobs] = useState<BackgroundJob[]>([])
  const [jobsLoaded, setJobsLoaded] = useState(false)
  const [tasksTimedOut, setTasksTimedOut] = useState(false)
  const [viewingOriginal, setViewingOriginal] = useState<NonNullable<UploadFile['original']> | null>(null)
  const bankImportHandoff = useBankImportHandoff(bankImportEnabled ? bankImportId ?? null : null)
  const jobIds = lastImport?.jobIds ?? NO_JOB_IDS

  // Deep-link preselection applies once, and only to a still-active account.
  // An archived or unknown id is dropped here — never replaced with another —
  // and reported so the mapper can tell the owner it was cleared.
  const [accountsLoaded, setAccountsLoaded] = useState(!!initialAccounts)
  const [staleDeepLink, setStaleDeepLink] = useState(false)
  const appliedInitialAccountRef = useRef(false)
  useEffect(() => {
    if (appliedInitialAccountRef.current || !initialAccountId || !accountsLoaded) return
    appliedInitialAccountRef.current = true
    if (resolveActiveAccountId(initialAccountId, accounts)) {
      setAccountId(initialAccountId)
    } else {
      setAccountId('')
      setStaleDeepLink(true)
    }
  }, [initialAccountId, accountsLoaded, accounts, setAccountId])

  useEffect(() => {
    if (initialAccounts) return
    fetch('/api/accounts')
      .then((r) => r.json())
      .then((json) => {
        setAccounts(activeAccountDestinations(json.data ?? []))
        setAccountsLoaded(true)
      })
      .finally(() => {
        setAccountsLoaded(true)
        setLoadingAccounts(false)
      })
  }, [initialAccounts])

  const handleAccountArchived = useCallback((id: string) => {
    setAccounts((prev) => prev.filter((a) => a.id !== id))
  }, [])

  /** Rebuild this upload URL without dropping the review, deep-linked account, or validated return target. */
  function uploadHref(): string {
    const params = new URLSearchParams()
    if (reviewId) params.set('reviewId', reviewId)
    if (initialAccountId && resolveActiveAccountId(initialAccountId, accounts)) params.set('accountId', initialAccountId)
    if (returnTo) params.set('returnTo', returnTo)
    const query = params.toString()
    return query ? `/upload?${query}` : '/upload'
  }

  // Poll only jobs created by this import, and never longer than two minutes.
  useEffect(() => {
    if (step !== 'done' || jobIds.length === 0) {
      setRecentJobs([])
      setJobsLoaded(false)
      setTasksTimedOut(false)
      return
    }
    let cancelled = false
    let polls = 0
    let fetching = false
    let timer: ReturnType<typeof setInterval> | null = null

    const loadJobs = async () => {
      if (fetching) return
      fetching = true
      try {
        const res = await fetch(`/api/jobs/recent?ids=${encodeURIComponent(jobIds.join(','))}`)
        const json = await res.json()
        if (!cancelled) {
          const jobs: BackgroundJob[] = json.data ?? []
          setRecentJobs(jobs)
          setJobsLoaded(true)
          if (jobs.length === jobIds.length && jobs.every((job) => job.status === 'DONE' || job.status === 'FAILED' || job.status === 'SKIPPED')) {
            if (timer) clearInterval(timer)
            timer = null
          }
        }
      } catch {
        if (!cancelled) setJobsLoaded(true)
      } finally {
        fetching = false
      }
    }

    setRecentJobs([])
    setJobsLoaded(false)
    setTasksTimedOut(false)
    loadJobs()
    timer = setInterval(() => {
      polls++
      if (polls >= 60) {
        if (timer) clearInterval(timer)
        timer = null
        setTasksTimedOut(true)
        return
      }
      loadJobs()
    }, 2000)

    return () => {
      cancelled = true
      if (timer) clearInterval(timer)
    }
  }, [step, jobIds])

  async function handleSkipOnboarding() {
    await fetch('/api/preferences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ onboardingStep: 'done' }),
    })
    router.push('/transactions')
  }

  async function finishOnboardingIfNeeded() {
    if (onboarding) {
      await fetch('/api/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ onboardingStep: 'done' }),
      })
    }
  }

  async function handleImportAnother() {
    await finishOnboardingIfNeeded()
    resetUploadDropzone()
    reset()
    setHandoffError('')
    if (initialAccountId && resolveActiveAccountId(initialAccountId, accounts)) setAccountId(initialAccountId)
    if (onboarding || bankImportId || returnTo) router.replace(uploadHref())
  }

  async function openReview() {
    setOpening(true)
    setHandoffError('')
    try {
      // Scoped uploads already linked every batch in the import transaction.
      const id = reviewId ?? (await reviewRequest('/api/reviews/from-import', ReviewRefSchema, { batchIds: lastImport?.batchIds })).id
      await finishOnboardingIfNeeded()
      resetUploadDropzone()
      reset()
      router.push(`/review/${id}`)
    } catch (e) { setHandoffError(reviewError(e)) }
    finally { setOpening(false) }
  }

  async function handleGoToTransactions() {
    await finishOnboardingIfNeeded()
    resetUploadDropzone()
    reset()
    router.push('/transactions')
  }

  async function handleStartOver() {
    const bankSessions = new Set(useUploadStore.getState().files.flatMap((file) =>
      file.original?.kind === 'bank' ? [file.original.sessionId] : []))
    for (const sessionId of bankSessions) await discardBankImportSession(sessionId)
    bankImportHandoff.reset()
    resetUploadDropzone()
    reset()
    if (bankImportId || returnTo) router.replace(uploadHref())
  }

  const displayStep = toDisplayStep(step)
  const importEvidence = classifyImportEvidence(
    lastImport?.reconciliations,
    lastImport?.fileCount ?? lastImport?.perFile?.length ?? undefined,
  )

  return (
    <div className="flex min-h-screen">
      {sidebar}
      <div className="flex min-w-0 flex-1 flex-col">
        <Header title="Import transactions" />
        <main className="flex min-w-0 flex-1 flex-col p-4 md:p-6" role="main">
          {!reviewId && <Link href={reviewEnabled ? '/review' : '/transactions'} className="mb-2 inline-flex min-h-11 items-center text-sm underline md:hidden">
            {reviewEnabled ? 'Review' : 'Transactions'}
          </Link>}
          {assignments && <AssignmentUpgrade {...assignments} />}
          {reviewId && <p className="mb-4 text-sm">Adding files to your review. <Link className="underline" href={`/review/${reviewId}`}>← Back to review{reviewLabel ? `: ${reviewLabel}` : ''}</Link>. Choose an account in this review.</p>}
          {!reviewId && returnTo && <p className="mb-4 text-sm"><a className="underline" href={returnTo}>← Back</a></p>}

          {onboarding && (
            <OnboardingBanner
              step={3}
              message="Upload a CSV, Excel or PDF statement from your bank to import transactions."
              onSkip={handleSkipOnboarding}
            />
          )}

          {bankImportHandoff.state === 'loading' && (
            <p className="mb-4 rounded-md border border-border bg-muted px-3 py-2 text-sm" role="status">
              Loading your {bankImportHandoff.bankName ?? 'bank'} download…
            </p>
          )}
          {bankImportHandoff.state === 'error' && (
            <div className="mb-4 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-3 text-sm" role="alert">
              <p>{bankImportHandoff.error}</p>
            </div>
          )}
          {bankImportId && bankImportHandoff.unsupported.length > 0 && (
            <div className="mb-4 rounded-md border border-border bg-muted/40 p-3 text-sm">
              <p>These bank files need manual upload to extract transactions:</p>
              <ul className="mt-2 space-y-2">
                {bankImportHandoff.unsupported.map((artifact) => (
                  <li key={artifact.artifactId}>
                    <p className="break-all">{artifact.filename}: {artifact.reason}</p>
                    <button type="button" className="mr-3 underline" onClick={() => setViewingOriginal(artifact.original)}>View original file</button>
                    <a className="underline" href={`/api/bank-import/sessions/${encodeURIComponent(bankImportId)}/artifacts/${encodeURIComponent(artifact.artifactId)}`}>Download original</a>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Progress indicator */}
          <nav aria-label="Upload progress" className="flex gap-6 mb-8 text-sm">
            {STEPS.map((item, i) => (
              <span key={item.key} aria-current={displayStep === item.key ? 'step' : undefined} className={`flex items-center gap-1.5 ${displayStep === item.key ? 'font-semibold text-foreground' : 'text-muted-foreground'}`}>
                <span className={`w-5 h-5 rounded-full border flex items-center justify-center text-xs ${displayStep === item.key ? 'border-foreground bg-foreground text-background' : ''}`}>
                  {i < STEPS.findIndex((step) => step.key === displayStep) ? '✓' : i + 1}
                </span>
                {item.label}
              </span>
            ))}
          </nav>

          {step === 'upload' && (
            <>
              {bankImportEnabled && !bankImportId && <ActiveSessionBanner />}
              {bankImportEnabled && (
                <div className="mb-4 flex items-center gap-3 text-sm text-muted-foreground">
                  <span>Or</span>
                  <BankImportButton label="Fetch from bank" />
                </div>
              )}
              <CsvDropzone />
            </>
          )}

          {/* Step 2: Select account + Map columns + live preview + import */}
          {(step === 'map-columns' || step === 'preview') && (
            <ColumnMapper
              reviewId={reviewId}
              assignments={assignments}
              accounts={accounts}
              loadingAccounts={loadingAccounts}
              onAccountCreated={(a) => setAccounts((prev) => [...prev, a])}
              onAccountArchived={handleAccountArchived}
              staleDeepLink={staleDeepLink}
              onStartOver={handleStartOver}
            />
          )}

        </main>
      </div>

      {viewingOriginal && <OriginalFileDialog original={viewingOriginal} onClose={() => setViewingOriginal(null)} />}
      <Dialog open={step === 'done'}>
        <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-auto">
          <DialogHeader>
            <DialogTitle>{lastImport && lastImport.imported === 0 ? 'Nothing new to import' : 'Import complete!'}</DialogTitle>
            <DialogDescription>
              {lastImport
                ? `Imported ${lastImport.imported} transaction${lastImport.imported === 1 ? '' : 's'}` +
                  (lastImport.duplicates ? ` · ${lastImport.duplicates} duplicates` : '') +
                  (lastImport.excluded ? ` · ${lastImport.excluded} excluded` : '') +
                  (lastImport.unreadable > 0 ? ` · ${lastImport.unreadable} rows couldn't be read` : '') + '.'
                : 'Your transactions have been imported.'}
            </DialogDescription>
          </DialogHeader>
          {lastImport?.perFile?.map((f, i) => <p key={i} className="break-all text-sm">
            {i + 1}. {f.filename}: {f.imported} imported · {f.duplicates} duplicates · {f.excluded} excluded · {f.locked} locked · {f.unreadable} unreadable
          </p>)}
          {lastImport && (
            <div className="space-y-2">
              <p className={importEvidence.kind === 'statement_totals_mismatch' && lastImport.imported > 0 ? 'text-sm text-amber-800' : 'text-sm text-muted-foreground'} role="status">
                {committedOutcomeMessage({ imported: lastImport.imported, duplicates: lastImport.duplicates, evidence: importEvidence })}
              </p>
              {importEvidence.kind === 'statement_totals_mismatch' && lastImport.imported <= 0 && (
                <p className="text-sm text-amber-800" role="status">{importOutcomeMessage(importEvidence)}</p>
              )}
              {importEvidence.kind === 'statement_totals_mismatch' && (
                <ReconciliationNotices items={importEvidence.mismatched} variant="banner" />
              )}
            </div>
          )}
          {lastImport?.lockedRows?.count ? <p className="rounded border border-amber-500 p-2 text-sm" role="status">
            {lastImport.lockedRows.count} row(s) from {lastImport.lockedRows.firstDate} to {lastImport.lockedRows.lastDate} were not imported because the period is locked.
            These rows may be missing from the closed books. <Link className="underline" href="/tax#period-lock">Review the period lock</Link>.
          </p> : null}

          {jobIds.length > 0 && (
            <div className="mt-4 space-y-2">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Background tasks</p>
              {!jobsLoaded && <p className="text-xs text-muted-foreground">Loading task status…</p>}
              {recentJobs.map((job) => (
                <div key={job.id} className="flex items-center justify-between text-sm">
                  <span>{JOB_TYPE_LABELS[job.type] ?? job.type}</span>
                  <span className={`text-xs ${
                    job.status === 'DONE' ? 'text-green-600' :
                    job.status === 'FAILED' ? 'text-red-600' :
                    'text-muted-foreground'
                  }`}>
                    {formatJobStatus(job)}
                  </span>
                </div>
              ))}
              {tasksTimedOut && (
                <p className="text-xs text-muted-foreground">Still running in the background — you can close this.</p>
              )}
            </div>
          )}

          {handoffError && <p role="alert" className="text-sm text-destructive">{handoffError}</p>}
          <DialogFooter className="mt-4 flex-col sm:flex-col">
            {reviewEnabled && (reviewId || !!lastImport?.batchIds?.length) &&
              <Button disabled={opening} className="min-h-11" onClick={openReview}>{reviewId ? 'Back to review' : 'Review imported transactions'}</Button>}
            <Button disabled={opening} className="min-h-11" variant="outline" onClick={handleImportAnother}>Import another file</Button>
            <Button disabled={opening} className="min-h-11" variant={reviewEnabled ? 'ghost' : 'default'} onClick={handleGoToTransactions}>Go to transactions</Button>
            {returnTo && <Button disabled={opening} className="min-h-11" variant="ghost" onClick={() => router.push(returnTo)}>Back</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
