'use client'

import { useEffect, useRef, useState } from 'react'
import { reviewError } from '@/lib/domain/review-client'
import {
  approveReviewConfirmationRequest,
  fetchReviewConfirmation,
  rejectReviewConfirmationRequest,
  type ReviewConfirmationDto,
} from '@/lib/domain/review-confirmation-client'
import { dispositionLabels, moneyText, receiptStamp } from './format'
import { actions, button, card, primary, statuses } from './styles'

export interface ReviewConfirmationCardProps {
  reviewId: string
  confirmationId: string
  onClose?: () => void
}

function dispositionText(value: string | undefined) {
  return value ? dispositionLabels[value] ?? value : null
}

function projectRoleText(value: string | undefined) {
  if (!value) return null
  const labels: Record<string, string> = {
    STANDARD: 'Standard',
    PERSONAL: 'Personal',
    SHARED_OVERHEAD: 'Shared overhead',
  }
  return labels[value] ?? value
}

function liveStatusText(value: string | undefined) {
  return value ? statuses[value as keyof typeof statuses] ?? value : null
}

export function ReviewConfirmationCard({ reviewId, confirmationId, onClose }: ReviewConfirmationCardProps) {
  const [dto, setDto] = useState<ReviewConfirmationDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const [actionError, setActionError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError('')
    setActionError('')
    setDto(null)
    fetchReviewConfirmation(reviewId, confirmationId)
      .then(data => { if (active) setDto(data) })
      .catch(e => { if (active) setLoadError(reviewError(e)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [reviewId, confirmationId, attempt])

  async function submit(kind: 'approve' | 'reject') {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    setActionError('')
    try {
      const updated = kind === 'approve'
        ? await approveReviewConfirmationRequest(reviewId, confirmationId)
        : await rejectReviewConfirmationRequest(reviewId, confirmationId)
      // Approve/reject responses omit `boundState`; keep the facts from the
      // initial GET so the summary stays visible after the status changes.
      setDto(prev => ({ ...updated, boundState: updated.boundState ?? prev?.boundState ?? null }))
    } catch (e) {
      setActionError(reviewError(e))
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  if (loading && !dto) {
    return (
      <section className={card} aria-label="Assistant confirmation request">
        <p role="status">Loading confirmation…</p>
      </section>
    )
  }

  if (loadError) {
    return (
      <section className={card} aria-label="Assistant confirmation request">
        <p role="alert" className="text-destructive">{loadError}</p>
        <div className={actions}>
          <button type="button" className={button} onClick={() => setAttempt(value => value + 1)}>Retry</button>
          {onClose && (
            <button type="button" className={button} onClick={onClose}>Close</button>
          )}
        </div>
      </section>
    )
  }

  if (!dto) {
    return (
      <section className={card} aria-label="Assistant confirmation request">
        <p role="status">Loading confirmation…</p>
      </section>
    )
  }

  const boundState = dto.boundState ?? null
  const boundAction = boundState?.action
  const isExpired =
    dto.status === 'EXPIRED' || !(Date.parse(dto.expiresAt) > Date.now())
  const canApprove = dto.status === 'PENDING' && !isExpired
  const canReject = dto.status === 'PENDING' || dto.status === 'APPROVED'

  const warnings = boundState?.warnings ?? []
  const conflicts = boundState?.ruleCheck?.conflicts ?? []

  const beforeDisposition = boundState?.before?.disposition
  const afterDisposition = boundState?.after?.disposition
    ?? (boundAction?.kind === 'SET_DISPOSITION' ? boundAction.disposition : dto.disposition ?? undefined)
  const beforeLabel = dispositionText(beforeDisposition)
  const afterLabel = dispositionText(afterDisposition)

  const targetCategoryName = boundAction?.kind === 'CATEGORIZE'
    ? boundAction.targetCategoryName ?? dto.targetCategoryId ?? undefined
    : undefined
  const assignment = boundState?.assignment

  const countsBefore = boundState?.countsBefore
  const countsAfter = boundState?.countsAfter
  const liveBefore = liveStatusText(boundState?.liveStatusBefore)
  const liveAfter = liveStatusText(boundState?.liveStatusAfter)

  return (
    <section className={card} aria-label="Assistant confirmation request">
      <h2 className="font-medium">Confirm assistant request</h2>
      <p>Requested by {dto.clientName ?? 'Connected assistant'}</p>

      {boundAction?.kind === 'SET_DISPOSITION' || dto.actionKind === 'SET_DISPOSITION' ? (
        (beforeLabel && afterLabel) ? (
          <p>{`Disposition: ${beforeLabel} → ${afterLabel}`}</p>
        ) : afterLabel ? (
          <p>{`Disposition: ${afterLabel}`}</p>
        ) : null
      ) : null}

      {boundAction?.kind === 'CATEGORIZE' || dto.actionKind === 'CATEGORIZE' ? (
        <>
          {targetCategoryName && <p>Category: {targetCategoryName}</p>}
          {boundState?.beforeCategories?.length ? (
            <p>
              Before: {boundState.beforeCategories
                .map(category => `${category.categoryName ?? 'No category'} × ${category.count}`)
                .join(', ')}
            </p>
          ) : null}
          {assignment?.mode === 'unchanged' && <p>Project assignment: unchanged</p>}
          {assignment?.mode === 'set' && (
            <>
              <p>
                {`Project assignment: set to ${assignment.projectName}`}
                {assignment.projectRole ? ` (${projectRoleText(assignment.projectRole)})` : ''}
                {assignment.reassignCount != null ? ` · ${assignment.reassignCount} to reassign` : ''}
              </p>
              <p>
                Close impact: {assignment.closeImpact?.length
                  ? assignment.closeImpact.map(close => `${close.taxYear} (${close.closeId})`).join(', ')
                  : 'none'}
              </p>
            </>
          )}
        </>
      ) : null}

      {boundState && (
        <p>
          {boundState.entryCount} {boundState.entryCount === 1 ? 'entry' : 'entries'}
          {' · '}
          {moneyText(boundState.currency, boundState.totalAmount)}
        </p>
      )}

      {countsBefore && countsAfter && (
        <div className="space-y-1">
          <p>Open: {countsBefore.open} → {countsAfter.open}</p>
          <p>Deferred: {countsBefore.deferred} → {countsAfter.deferred}</p>
          <p>Dismissed: {countsBefore.dismissed} → {countsAfter.dismissed}</p>
          <p>Unresolved: {countsBefore.unresolved} → {countsAfter.unresolved}</p>
        </div>
      )}

      {(liveBefore || liveAfter) && (
        <p>
          {liveBefore && liveAfter
            ? `Review status: ${liveBefore} → ${liveAfter}`
            : `Review status: ${liveBefore ?? liveAfter}`}
        </p>
      )}

      {warnings.length > 0 && (
        <div className="space-y-1 rounded-lg border p-3">
          {warnings.map((warning, index) => (
            <p key={`${warning.code}-${index}`} className="text-amber-800">{warning.message}</p>
          ))}
        </div>
      )}

      {conflicts.length > 0 && (
        <div className="space-y-2 rounded-lg border p-3">
          <ul className="space-y-1">
            {conflicts.map(conflict => (
              <li key={conflict.ruleId}>
                Priority {conflict.priority}: {conflict.ruleName}
                {' — '}
                {conflict.conflictKinds.join(', ')}
                {' · '}
                {conflict.count} {conflict.count === 1 ? 'entry' : 'entries'}
              </li>
            ))}
          </ul>
          <p>This preview changes just these entries; future imports may still follow the rule.</p>
        </div>
      )}

      {dto.expiresAt && <p>Expires: {receiptStamp(dto.expiresAt)}</p>}

      {dto.status === 'CONSUMED' ? (
        <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
          <p className="font-medium">Already used</p>
          <p>This confirmation has already been used.</p>
          {dto.consumedAt && <p>Used: {receiptStamp(dto.consumedAt)}</p>}
        </div>
      ) : dto.status === 'REJECTED' ? (
        <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
          <p className="font-medium">Rejected</p>
          <p>This confirmation was declined in Backoffice.</p>
        </div>
      ) : dto.status === 'APPROVED' ? (
        <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
          <p className="font-medium">Approved</p>
          {dto.approvedAt && <p>Approved: {receiptStamp(dto.approvedAt)}</p>}
          <p>The assistant can now apply this exact decision.</p>
        </div>
      ) : isExpired ? (
        <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
          <p className="font-medium">Expired</p>
          <p>This confirmation expired. Preview and request it again.</p>
        </div>
      ) : null}

      {actionError && <p role="alert" className="text-destructive">{actionError}</p>}

      <div className={actions}>
        {canApprove && (
          <button type="button" className={primary} disabled={submitting} onClick={() => submit('approve')}>
            Approve
          </button>
        )}
        {canReject && (
          <button type="button" className={button} disabled={submitting} onClick={() => submit('reject')}>
            Reject
          </button>
        )}
        {onClose && (
          <button type="button" className={button} disabled={submitting} onClick={onClose}>Close</button>
        )}
      </div>
    </section>
  )
}
