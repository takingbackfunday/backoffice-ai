const SERIALIZATION_FAILURES = new Set(['P2034', '40001', '40P01'])

export function isSerializationConflict(error: unknown) {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { code?: string; name?: string; cause?: { originalCode?: string };
    meta?: { driverAdapterError?: { cause?: { originalCode?: string } } } }
  // A Prisma driver can throw at COMMIT before Prisma creates a P2034.
  return SERIALIZATION_FAILURES.has(candidate.code ?? '') ||
    SERIALIZATION_FAILURES.has(candidate.meta?.driverAdapterError?.cause?.originalCode ?? '') ||
    (candidate.name === 'DriverAdapterError' && SERIALIZATION_FAILURES.has(candidate.cause?.originalCode ?? ''))
}
