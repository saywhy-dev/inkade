import { describe, expect, test } from "bun:test";
import { BoundedLruCache } from "./bounded-cache.ts";

describe("BoundedLruCache weight accounting & eviction", () => {
  test("tracks exact totalWeight across insert, overwrite, touch, delete, deleteWhere, take, prune, and clear", () => {
    let nowMs = 1_000;
    const measuredKeys: string[] = [];
    const evictions: Array<{ readonly key: string; readonly reason: "expired" | "capacity" }> = [];

    const cache = new BoundedLruCache<string, string>({
      maxEntries: 10,
      maxTotalWeight: 20,
      measureWeight: (value, key) => {
        measuredKeys.push(key);
        return value.length;
      },
      ttlMs: 500,
      pruneThrottleMs: 0,
      now: () => nowMs,
      onEvict: (key, _value, reason) => {
        evictions.push({ key, reason });
      },
    });

    expect(cache.totalWeight).toBe(0);
    cache.set("a", "12345"); // 5
    cache.set("b", "1234567"); // 7
    expect(measuredKeys).toEqual(["a", "b"]);
    expect(cache.totalWeight).toBe(12);

    // Overwrite same key with larger weight: subtract 5 first, then add 8 -> 15 (no eviction)
    cache.set("a", "12345678"); // 8
    expect(cache.totalWeight).toBe(15);
    expect(cache.size).toBe(2);

    // Overwrite same key with smaller weight -> 10
    cache.set("a", "123"); // 3
    expect(cache.totalWeight).toBe(10);

    // Touching LRU does not change totalWeight
    expect(cache.get("b", { touchLru: true })).toBe("1234567");
    expect(cache.totalWeight).toBe(10);

    // Exceed maxTotalWeight (10 + 12 = 22 > 20): evicts LRU "a" (3), leaving "b" (7) + "c" (12) = 19
    cache.set("c", "123456789012"); // 12
    expect(cache.get("a")).toBeUndefined();
    expect(cache.size).toBe(2);
    expect(cache.totalWeight).toBe(19);
    expect(evictions).toContainEqual({ key: "a", reason: "capacity" });

    // delete reduces exact weight
    expect(cache.delete("missing")).toBe(false);
    expect(cache.delete("b")).toBe(true);
    expect(cache.totalWeight).toBe(12);

    // take removes entry and subtracts weight
    expect(cache.take("c")).toBe("123456789012");
    expect(cache.totalWeight).toBe(0);

    // deleteWhere removes matching entries and keeps exact weight
    cache.set("keep-1", "ab");
    cache.set("drop-1", "cde");
    cache.set("drop-2", "fghi");
    expect(cache.totalWeight).toBe(9);
    expect(cache.deleteWhere((key) => key.startsWith("drop-"))).toBe(2);
    expect(cache.totalWeight).toBe(2);

    // TTL expiry via get and prune subtracts exact weight
    cache.set("soon", "xy", 100);
    expect(cache.totalWeight).toBe(4);
    nowMs = 1_150;
    expect(cache.get("soon")).toBeUndefined();
    expect(cache.totalWeight).toBe(2);
    expect(evictions).toContainEqual({ key: "soon", reason: "expired" });

    nowMs = 1_600;
    cache.prune(true, nowMs);
    expect(cache.size).toBe(0);
    expect(cache.totalWeight).toBe(0);
    expect(evictions).toContainEqual({ key: "keep-1", reason: "expired" });

    // clear resets size and weight
    cache.set("x", "1234");
    expect(cache.totalWeight).toBe(4);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.totalWeight).toBe(0);
  });

  test("rejects oversized single entry without looping or evicting healthy entries, and drops stale same-key entry", () => {
    const evictions: string[] = [];
    const cache = new BoundedLruCache<string, number>({
      maxEntries: 5,
      maxTotalWeight: 10,
      measureWeight: (value) => value,
      onEvict: (key) => {
        evictions.push(key);
      },
    });

    cache.set("a", 4);
    cache.set("b", 5);
    expect(cache.totalWeight).toBe(9);

    // Oversized new key is rejected cleanly; healthy entries stay intact
    cache.set("huge", 11);
    expect(cache.get("huge")).toBeUndefined();
    expect(cache.get("a")).toBe(4);
    expect(cache.get("b")).toBe(5);
    expect(cache.totalWeight).toBe(9);
    expect(evictions).toEqual([]);

    // Overwriting existing key with oversized value removes the stale entry and subtracts its weight
    cache.set("a", 15);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBe(5);
    expect(cache.totalWeight).toBe(5);

    // Infinity weight is also rejected against finite maxTotalWeight
    cache.set("inf", Number.POSITIVE_INFINITY);
    expect(cache.get("inf")).toBeUndefined();
    expect(cache.totalWeight).toBe(5);

    // Exact boundary weight === maxTotalWeight is accepted and evicts prior entries
    cache.set("exact", 10);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("exact")).toBe(10);
    expect(cache.totalWeight).toBe(10);
  });

  test("normalizes negative/NaN weights and defaults to unit weight when measureWeight is omitted", () => {
    const unitCache = new BoundedLruCache<string, string>({
      maxEntries: 5,
      maxTotalWeight: 2,
    });
    unitCache.set("k1", "long-value-1");
    unitCache.set("k2", "long-value-2");
    unitCache.set("k3", "long-value-3");
    expect(unitCache.size).toBe(2);
    expect(unitCache.totalWeight).toBe(2);
    expect(unitCache.get("k1")).toBeUndefined();

    const weirdWeightCache = new BoundedLruCache<string, number>({
      maxEntries: 5,
      maxTotalWeight: 10,
      measureWeight: (value) => value,
    });
    weirdWeightCache.set("neg", -5);
    weirdWeightCache.set("nan", Number.NaN);
    expect(weirdWeightCache.size).toBe(2);
    expect(weirdWeightCache.totalWeight).toBe(0);
  });
});
