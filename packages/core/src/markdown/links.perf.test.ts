import { describe, expect, it } from "bun:test";
import { extractInlineTags } from "./links.ts";

/**
 * Latency regression gate (isolated Phase B perf shard).
 *
 * `extractInlineTags` ran a full unified/remark-parse pipeline per call, i.e. ~48µs per task, so every
 * Tasks search keystroke re-parsed the AST for all loaded tasks (measured 116ms per pass over 2,000
 * tasks). The memoized implementation parses each distinct task string once.
 */
const SAMPLE_TAGS = [
  "Ship the release notes #release #docs",
  "Fix flaky **sync** test for `DocumentRepo` (401 retry) #eng",
  "Review PR with [[Design Doc]] link #design",
  "Call mum #personal tomorrow",
  "Plain task without tags",
];

function buildTasks(count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `${SAMPLE_TAGS[index % SAMPLE_TAGS.length]} #t${index}`,
  );
}

describe("extractInlineTags repeated filter-pass latency", () => {
  it("extracts tags across 2,000 unique single-line tasks in a cold pass without AST overhead", () => {
    const coldTasks = Array.from(
      { length: 2_000 },
      (_, index) => `Cold sprint task ${index} for #q3-release #owner_${index % 17} #cold-${index}`,
    );
    const startedAt = performance.now();
    let totalTags = 0;
    for (const task of coldTasks) {
      totalTags += extractInlineTags(task).length;
    }
    const elapsedMs = performance.now() - startedAt;
    console.log(`extractInlineTags cold pass over 2,000 tasks = ${elapsedMs.toFixed(1)}ms`);

    expect(totalTags).toBe(6_000);
    expect(elapsedMs).toBeLessThan(25);
  });

  it("re-filters 2,000 tasks without re-parsing Markdown ASTs", () => {
    const tasks = buildTasks(2_000);
    // Cold pass (one parse per distinct string) is not asserted: it is bounded by unique task text.
    for (const task of tasks) extractInlineTags(task);

    const startedAt = performance.now();
    let matched = 0;
    for (const task of tasks) {
      const inlineTags = extractInlineTags(task).join(" ");
      if (`${task} ${inlineTags}`.toLowerCase().includes("sync")) matched += 1;
    }
    const elapsedMs = performance.now() - startedAt;
    console.log(`extractInlineTags warm pass over 2,000 tasks = ${elapsedMs.toFixed(1)}ms`);

    expect(matched).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(20);
  });
});
