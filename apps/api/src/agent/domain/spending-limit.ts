/** The limit each member must stay within, as the validator reads it. */
export function spendingLimitLine(
  amountVnd: number | undefined,
  caps: readonly (number | null | undefined)[],
): string | null {
  const set = caps.filter((cap): cap is number => typeof cap === 'number');
  const limit = amountVnd ?? (set.length > 0 ? Math.min(...set) : null);

  if (limit === null) {
    return null;
  }

  return `Spending rule: each member, whatever their own cap, may spend at most ${limit} VND over the whole plan. If that is very low, choose items whose priceVnd is 0.`;
}
