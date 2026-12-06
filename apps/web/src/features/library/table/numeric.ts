import { roundToTwoDecimals } from "../../shared/formatters.ts";

/** Parses numeric property values from numbers or numeric strings, returning NaN otherwise. */
export function parseNumericProperty(raw: unknown): number {
  if (typeof raw === "number") return raw;
  if (typeof raw === "string") return Number(raw);
  return Number.NaN;
}

/** Sums finite numeric values extracted from a collection, rounded to 2 decimal places. */
export function sumNumericField<T>(
  items: readonly T[],
  getValue: (item: T) => unknown,
): { readonly sum: number; readonly count: number } {
  let sum = 0;
  let count = 0;
  for (const item of items) {
    const num = parseNumericProperty(getValue(item));
    if (Number.isFinite(num)) {
      sum += num;
      count += 1;
    }
  }
  return { sum: roundToTwoDecimals(sum), count };
}
