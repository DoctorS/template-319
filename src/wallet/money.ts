const MONEY_PATTERN = /^-?(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/;

/** Parse decimal text without passing through binary floating point. */
export function minorUnits(value: string): bigint {
  if (!MONEY_PATTERN.test(value)) {
    throw new Error(
      'Money must be a decimal string with at most two fractional digits and 16 integer digits',
    );
  }
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.');
  const result = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  return negative ? -result : result;
}

export function money(value: bigint): string {
  const absolute = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, '0')}`;
}

export function positiveAmount(value: string): string {
  const amount = minorUnits(value);
  if (amount <= 0n) throw new Error('Amount must be greater than zero');
  return money(amount);
}
