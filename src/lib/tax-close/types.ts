/**
 * Rental tax-year close — shared domain primitives.
 *
 * Money in this module is always a signed **integer number of cents**
 * (`Cents`). The SDD requires allocations to sum to the source row "to the
 * cent", so exact integer arithmetic is used throughout the pure core instead
 * of floating point. `decimal.js` (via `@/lib/money`) is used only at the
 * parse/format boundary, never for arithmetic between amounts.
 */

import type Decimal from 'decimal.js'
import { fmtMoney, money } from '@/lib/money'

/** Signed integer number of cents, e.g. -294000 for -$2,940.00. */
export type Cents = number

export class TaxCloseError extends Error {}

const AMOUNT_RE = /^-?\d{1,14}(?:\.\d{1,2})?$/

/** Parse a signed decimal string to integer cents without float drift. */
export function parseCents(raw: string): Cents {
  const trimmed = raw.trim()
  if (!AMOUNT_RE.test(trimmed)) throw new TaxCloseError(`Invalid amount: ${raw}`)
  return money(trimmed).times(100).round().toNumber()
}

/** Convert a Prisma/Decimal amount to integer cents at the DB boundary. */
export function centsFromDecimal(value: Decimal.Value): Cents {
  return money(value).times(100).round().toNumber()
}

/** Format integer cents as a fixed-2 signed decimal string, e.g. "-2940.00". */
export function centsToString(cents: Cents): string {
  assertCents(cents, 'cents')
  return fmtMoney(money(cents).div(100))
}

/** Cents as a number at the display/serialization boundary, e.g. -2940.00. */
export function centsToDisplay(cents: Cents): number {
  assertCents(cents, 'cents')
  return money(cents).div(100).toDecimalPlaces(2).toNumber()
}

export function sumCents(values: Cents[]): Cents {
  let total = 0
  for (const value of values) {
    assertCents(value, 'cents')
    total += value
  }
  return total
}

/** Throw unless `value` is a safe integer number of cents. */
export function assertCents(value: Cents, label = 'amount'): void {
  if (!Number.isSafeInteger(value)) throw new TaxCloseError(`${label} must be integer cents, got ${value}`)
}
