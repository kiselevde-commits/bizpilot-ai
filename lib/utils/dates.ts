/**
 * Proposal validity is stored as a date-only value. It is inclusive through
 * the end of that UTC date, so expiry/rejection starts at 00:00 UTC the next
 * day.
 */
export function startOfNextUtcDay(value: Date): Date {
  return new Date(
    Date.UTC(
      value.getUTCFullYear(),
      value.getUTCMonth(),
      value.getUTCDate() + 1,
    ),
  );
}

export function isAcceptedWithinValidity(
  acceptedAt: Date,
  validUntil: Date | null,
): boolean {
  return !validUntil || acceptedAt < startOfNextUtcDay(validUntil);
}

export function isValidityExpired(
  validUntil: Date | null,
  now: Date = new Date(),
): boolean {
  return validUntil !== null && now >= startOfNextUtcDay(validUntil);
}
