/** Panel keyword only from a server-stored pending offer on the saved receipt — never a client expectation. */
export function pendingRuleOfferKeyword(afterState: unknown): string | null {
  if (!afterState || typeof afterState !== 'object') return null
  const offer = (afterState as { ruleOffer?: unknown }).ruleOffer
  if (!offer || typeof offer !== 'object' || Array.isArray(offer)) return null
  const { status, keyword } = offer as { status?: unknown; keyword?: unknown }
  return status === 'pending' && typeof keyword === 'string' && keyword.trim().length > 0 ? keyword : null
}
