/**
 * Zero-dependency, Zod-free primitives for closed domain literal sets and exhaustive checks.
 *
 * Keep this module free of imports so lightweight entrypoints (`protocol-lite`, `worker-safe`,
 * `clipper-lite`) can consume `LiteralSet` and `assertNever` without inflating worker/content
 * script bundles or introducing circular dependencies.
 */

type _Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";
type _WordState = "start" | "lower_or_digit" | "upper";

type _BuildConstantKey<
  S extends string,
  State extends _WordState = "start",
  Acc extends string = "",
> = S extends `${infer Ch}${infer Rest}`
  ? Ch extends _Digit
    ? _BuildConstantKey<Rest, "lower_or_digit", `${Acc}${Ch}`>
    : Uppercase<Ch> extends Lowercase<Ch>
      ? _BuildConstantKey<Rest, "start", Acc>
      : Ch extends Uppercase<Ch>
        ? _BuildConstantKey<
            Rest,
            "upper",
            `${Acc}${State extends "upper" ? Lowercase<Ch> : Ch}`
          >
        : _BuildConstantKey<
            Rest,
            "lower_or_digit",
            `${Acc}${State extends "start" ? Uppercase<Ch> : Ch}`
          >
  : Acc;

type _FinalizeConstantKey<Orig extends string, Built extends string> = Built extends ""
  ? Orig
  : Built extends `${_Digit}${string}`
    ? `V${Built}`
    : Built;

/**
 * Compile-time PascalCase key mapping mirroring the runtime `toConstantKey` transformation:
 * `object.upsert` -> `ObjectUpsert`, `zh-CN` -> `ZhCn`, `p1` -> `P1`, `hard_delete` -> `HardDelete`.
 */
export type ConstantKey<S extends string> = _FinalizeConstantKey<S, _BuildConstantKey<S>>;

export interface LiteralSet<T extends readonly [string, ...string[]]> {
  readonly values: T;
  readonly byKey: { readonly [K in T[number] as ConstantKey<K>]: K };
  readonly set: ReadonlySet<T[number]>;
  readonly is: (value: unknown) => value is T[number];
}

function toConstantKey(value: string): string {
  const normalized = value.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  const parts = normalized.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (parts.length === 0) return value;
  const key = parts
    .map((part) => {
      if (/^\d+$/.test(part)) return part;
      return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
    })
    .join("");
  return /^\d/.test(key) ? `V${key}` : key;
}

/**
 * Defines a canonical closed domain literal set with frozen tuple `.values` (compatible with
 * Drizzle `text(..., { enum: X.values })` and Zod v4 `z.enum(X.values)`), PascalCase `.byKey`,
 * lookup `.set`, and narrowing predicate `.is`.
 */
export function defineLiteralSet<const T extends readonly [string, ...string[]]>(
  values: T,
): LiteralSet<T> {
  if (values.length === 0) {
    throw new Error("defineLiteralSet requires at least one literal value");
  }
  const seenValues = new Set<string>();
  const byKey: Record<string, string> = {};
  const seenKeys = new Set<string>();
  for (const value of values) {
    if (seenValues.has(value)) {
      throw new Error(`Duplicate literal value in defineLiteralSet: ${value}`);
    }
    seenValues.add(value);
    const key = toConstantKey(value);
    if (seenKeys.has(key)) {
      throw new Error(`Duplicate constant key "${key}" in defineLiteralSet for value: ${value}`);
    }
    seenKeys.add(key);
    byKey[key] = value;
  }
  const frozenValues: T = Object.freeze(values);
  const frozenByKey = Object.freeze(byKey) as {
    readonly [K in T[number] as ConstantKey<K>]: K;
  };
  return Object.freeze({
    values: frozenValues,
    byKey: frozenByKey,
    set: seenValues,
    is: (value: unknown): value is T[number] =>
      typeof value === "string" && seenValues.has(value),
  });
}

/**
 * Defines an ordered subset of a parent `LiteralSet`, preserving caller order (for UI display
 * sequences) while failing fast if any value falls outside `parent.set`.
 */
export function defineLiteralSubset<
  const T extends readonly [string, ...string[]],
  const S extends readonly [T[number], ...T[number][]],
>(parent: LiteralSet<T>, values: S): LiteralSet<S> {
  for (const value of values) {
    if (!parent.set.has(value)) {
      throw new Error(`Value "${value}" is not a member of parent LiteralSet`);
    }
  }
  return defineLiteralSet(values);
}

/**
 * Single repository-wide exhaustive switch/branch assertion helper.
 */
export function assertNever(value: never, context?: string): never {
  throw new Error(
    context
      ? `Unexpected exhaustive value (${context}): ${String(value)}`
      : `Unexpected exhaustive value: ${String(value)}`,
  );
}
