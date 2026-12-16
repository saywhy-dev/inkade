import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  createOrderKeyBetween,
  createOrderKeysBetween,
  InkadeError,
  isValidOrderKey,
} from "./index.ts";

const FC_OPTIONS = { seed: 42, numRuns: 100 } as const;

type InsertOp =
  | { readonly kind: "prepend" }
  | { readonly kind: "append" }
  | { readonly kind: "middle"; readonly ratio: number }
  | { readonly kind: "batch"; readonly ratio: number; readonly count: number };

const arbInsertOp: fc.Arbitrary<InsertOp> = fc.oneof(
  fc.constant<InsertOp>({ kind: "prepend" }),
  fc.constant<InsertOp>({ kind: "append" }),
  fc.double({ min: 0, max: 1, noNaN: true }).map((ratio): InsertOp => ({ kind: "middle", ratio })),
  fc
    .tuple(fc.double({ min: 0, max: 1, noNaN: true }), fc.integer({ min: 1, max: 4 }))
    .map(([ratio, count]): InsertOp => ({ kind: "batch", ratio, count })),
);

describe("ordering fractional-indexing property invariants (fast-check)", () => {
  test("arbitrary sequences of prepend/append/middle/batch insertions preserve strict lexicographic order, uniqueness, and key validity", () => {
    fc.assert(
      fc.property(fc.array(arbInsertOp, { minLength: 1, maxLength: 45 }), (ops) => {
        const keys: string[] = [];
        let expectedCount = 0;

        for (const op of ops) {
          if (op.kind === "prepend") {
            const nextKey = keys[0] ?? null;
            const created = createOrderKeyBetween(null, nextKey);
            keys.unshift(created);
            expectedCount += 1;
          } else if (op.kind === "append") {
            const prevKey = keys[keys.length - 1] ?? null;
            const created = createOrderKeyBetween(prevKey, null);
            keys.push(created);
            expectedCount += 1;
          } else if (op.kind === "middle") {
            const idx = Math.floor(op.ratio * (keys.length + 1));
            const clampedIdx = Math.min(idx, keys.length);
            const prevKey = clampedIdx > 0 ? (keys[clampedIdx - 1] ?? null) : null;
            const nextKey = clampedIdx < keys.length ? (keys[clampedIdx] ?? null) : null;
            const created = createOrderKeyBetween(prevKey, nextKey);
            keys.splice(clampedIdx, 0, created);
            expectedCount += 1;
          } else {
            const idx = Math.floor(op.ratio * (keys.length + 1));
            const clampedIdx = Math.min(idx, keys.length);
            const prevKey = clampedIdx > 0 ? (keys[clampedIdx - 1] ?? null) : null;
            const nextKey = clampedIdx < keys.length ? (keys[clampedIdx] ?? null) : null;
            const batch = createOrderKeysBetween(prevKey, nextKey, op.count);
            expect(batch).toHaveLength(op.count);
            keys.splice(clampedIdx, 0, ...batch);
            expectedCount += op.count;
          }
        }

        expect(keys).toHaveLength(expectedCount);
        expect(new Set(keys).size).toBe(keys.length);

        for (let i = 0; i < keys.length; i += 1) {
          const key = keys[i]!;
          expect(isValidOrderKey(key)).toBe(true);
          if (i > 0) {
            expect(keys[i - 1]! < key).toBe(true);
          }
        }

        // Standard UTF-16 lexicographic sort leaves keys unchanged
        expect([...keys].sort()).toEqual(keys);
      }),
      FC_OPTIONS,
    );
  });

  test("createOrderKeysBetween stays strictly bounded between arbitrary valid endpoints and rejects inverted/equal bounds", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 12 }),
        fc.integer({ min: 1, max: 6 }),
        (seedCount, batchCount) => {
          const anchors = createOrderKeysBetween(null, null, seedCount);
          expect(anchors).toHaveLength(seedCount);

          for (let i = 0; i < anchors.length - 1; i += 1) {
            const left = anchors[i]!;
            const right = anchors[i + 1]!;
            const inner = createOrderKeysBetween(left, right, batchCount);
            expect(inner).toHaveLength(batchCount);

            const chain = [left, ...inner, right];
            for (let j = 1; j < chain.length; j += 1) {
              expect(chain[j - 1]! < chain[j]!).toBe(true);
              expect(isValidOrderKey(chain[j]!)).toBe(true);
            }

            // Inverted and equal ranges must always throw VALIDATION_ERROR
            expect(() => createOrderKeyBetween(right, left)).toThrow(InkadeError);
            expect(() => createOrderKeyBetween(left, left)).toThrow(InkadeError);
            expect(() => createOrderKeysBetween(right, left, batchCount)).toThrow(InkadeError);
            expect(createOrderKeysBetween(left, right, 0)).toEqual([]);
          }
        },
      ),
      FC_OPTIONS,
    );
  });

  test("isValidOrderKey rejects non-base62, under-length, over-length, and invalid fractional strings", () => {
    const arbInvalidKey = fc.oneof(
      fc.constant(""),
      fc.stringMatching(/^[A-Za-z]$/),
      fc.stringMatching(/^[A-Za-z0-9]{257,280}$/),
      fc.stringMatching(/^[0-9][A-Za-z0-9]{1,8}$/),
      fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{1,6}[!@#$%^&*()_+\-\s][A-Za-z0-9]{0,4}$/),
      fc.constantFrom("a00", "A000", "b0", "A00000000000000000000000000"),
    );

    fc.assert(
      fc.property(arbInvalidKey, (badKey) => {
        expect(isValidOrderKey(badKey)).toBe(false);
      }),
      FC_OPTIONS,
    );
  });
});
