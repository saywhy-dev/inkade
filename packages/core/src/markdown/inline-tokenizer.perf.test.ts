import { describe, expect, it } from "bun:test";
import { tokenizeInlineMarkdown } from "./inline-tokenizer.ts";

/**
 * Latency regression gate (runs in the isolated Phase B perf shard, see scripts/run-tests-parallel.ts).
 *
 * The pre-fix scanner rescanned to end-of-line for every candidate opener, so a single 64KB line of
 * generated Markdown froze the renderer for ~10s (measured 9,847.9ms) — an agent-writable DoS on every
 * outline row, search hit, and mobile list. These bounds leave ~100x headroom over the linear scanner
 * while still failing loudly if quadratic rescanning ever comes back.
 */
const ADVERSARIAL_UNITS = ["**a ", "==a ", "~~a ", "_a ", "[a ", "[[a ", "((a ", "[a](b"] as const;
const BUDGET_MS_PER_64KB = 250;

describe("packages/core inline-tokenizer adversarial latency", () => {
  for (const unit of ADVERSARIAL_UNITS) {
    it(`tokenizes a 64KB "${unit}" line in linear time`, () => {
      const repeats = Math.ceil(64_000 / unit.length);
      const line = unit.repeat(repeats);
      expect(line.length).toBeGreaterThanOrEqual(64_000);

      const startedAt = performance.now();
      const tokens = tokenizeInlineMarkdown(line);
      const elapsedMs = performance.now() - startedAt;
      console.log(`tokenizeInlineMarkdown(${JSON.stringify(unit)} x${repeats}) = ${elapsedMs.toFixed(1)}ms`);

      expect(tokens.length).toBeGreaterThan(0);
      expect(elapsedMs).toBeLessThan(BUDGET_MS_PER_64KB);
    });
  }
});
