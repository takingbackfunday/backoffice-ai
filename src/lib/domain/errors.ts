export class DomainError extends Error {
  constructor(message: string, readonly status = 409, readonly code = 'CONFLICT') {
    super(message)
  }
}
export const missing = () => new DomainError('Record not found.', 404, 'NOT_FOUND')
export const stale = () => new DomainError('The records changed. Refresh and review the new details.', 409, 'STALE_PREVIEW')
export const invalid = (message: string) => new DomainError(message, 400, 'INVALID_REQUEST')
