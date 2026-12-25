import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  CGROUP_V1_MEMORY_LIMIT_PATH,
  CGROUP_V2_MEMORY_MAX_PATH,
  LARGE_MEMORY_THRESHOLD_BYTES,
  MICRO_MEMORY_THRESHOLD_BYTES,
  parseCgroupMemoryLimitBytes,
  resolveMemoryProfile,
  selectMemoryProfileForBytes,
} from "./memory-profile.ts";

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
const REPO_ROOT = resolve(import.meta.dir, "../../../..");

interface GraphSummary {
  readonly inputs: readonly string[];
  readonly directImports: readonly string[];
}

async function inspectEntrypointGraph(relEntrypoint: string): Promise<GraphSummary> {
  const script = `
    import { mkdtempSync, rmSync } from "node:fs";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    const entry = ${JSON.stringify(relEntrypoint)};
    const outdir = mkdtempSync(join(tmpdir(), "inkade-depgraph-"));
    try {
      const result = await Bun.build({
        entrypoints: [entry],
        target: "bun",
        outdir,
        metafile: true,
      });
      if (!result.success) {
        throw new Error("Bun.build failed for " + entry);
      }
      const metaInputs = result.metafile?.inputs ?? {};
      const inputs = Object.keys(metaInputs);
      const directImports = (metaInputs[entry]?.imports ?? []).map((imp) => imp.path);
      console.log(JSON.stringify({ inputs, directImports }));
    } finally {
      rmSync(outdir, { recursive: true, force: true });
    }
  `;
  const tempDir = mkdtempSync(join(tmpdir(), "inkade-depgraph-test-"));
  const stdoutPath = join(tempDir, "stdout.txt");
  const stderrPath = join(tempDir, "stderr.txt");
  try {
    // Redirect stdio to files: Bun 1.3.14 can return 0 bytes from `stdout: "pipe"` after JSDOM tests in the same worker.
    const proc = Bun.spawnSync([process.execPath, "-e", script], {
      cwd: REPO_ROOT,
      stdout: Bun.file(stdoutPath),
      stderr: Bun.file(stderrPath),
    });
    const stderr = await Bun.file(stderrPath).text();
    expect(proc.exitCode, `subprocess failed (exit=${proc.exitCode}): ${stderr}`).toBe(0);
    const stdout = await Bun.file(stdoutPath).text();
    return JSON.parse(stdout) as GraphSummary;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function findForbidden(paths: readonly string[], needles: readonly string[]): string[] {
  return paths.filter((entry) => needles.some((needle) => entry.includes(needle)));
}

describe("memory-profile", () => {
  test("parses cgroup v2/v1 byte limits and ignores max, sentinel, empty, or corrupt values", () => {
    expect(parseCgroupMemoryLimitBytes("1073741824\n")).toBe(GIB);
    expect(parseCgroupMemoryLimitBytes("max")).toBeNull();
    expect(parseCgroupMemoryLimitBytes("MAX\n")).toBeNull();
    expect(parseCgroupMemoryLimitBytes("9223372036854771712")).toBeNull();
    expect(parseCgroupMemoryLimitBytes("0")).toBeNull();
    expect(parseCgroupMemoryLimitBytes("-1024")).toBeNull();
    expect(parseCgroupMemoryLimitBytes("not-a-number")).toBeNull();
    expect(parseCgroupMemoryLimitBytes("512m")).toBeNull();
    expect(parseCgroupMemoryLimitBytes("")).toBeNull();
    expect(parseCgroupMemoryLimitBytes(null)).toBeNull();
  });

  test("prioritizes cgroup v2 -> cgroup v1 -> os.totalmem() -> conservative fallback", () => {
    const v2Hit = resolveMemoryProfile({
      env: {},
      readTextFile: (path) => {
        if (path === CGROUP_V2_MEMORY_MAX_PATH) return String(GIB);
        if (path === CGROUP_V1_MEMORY_LIMIT_PATH) return String(4 * GIB);
        return null;
      },
      getTotalMemBytes: () => 16 * GIB,
    });
    expect(v2Hit.profile).toBe("micro");
    expect(v2Hit.source).toBe("cgroup-v2");
    expect(v2Hit.detectedBytes).toBe(GIB);
    expect(v2Hit.useSmol).toBe(true);
    expect(v2Hit.recommendedBunFlags).toEqual(["--smol"]);
    expect(v2Hit.keepFullSpeedJit).toBe(true);
    expect(v2Hit.jitPolicy).toBe("full-speed");

    const v2MaxToV1 = resolveMemoryProfile({
      env: {},
      readTextFile: (path) => {
        if (path === CGROUP_V2_MEMORY_MAX_PATH) return "max\n";
        if (path === CGROUP_V1_MEMORY_LIMIT_PATH) return String(2 * GIB);
        return null;
      },
      getTotalMemBytes: () => 16 * GIB,
    });
    expect(v2MaxToV1.profile).toBe("standard");
    expect(v2MaxToV1.source).toBe("cgroup-v1");
    expect(v2MaxToV1.detectedBytes).toBe(2 * GIB);
    expect(v2MaxToV1.useSmol).toBe(false);
    expect(v2MaxToV1.recommendedBunFlags).toEqual([]);
    expect(v2MaxToV1.keepFullSpeedJit).toBe(true);

    const v1SentinelToOs = resolveMemoryProfile({
      env: {},
      readTextFile: (path) => {
        if (path === CGROUP_V2_MEMORY_MAX_PATH) return "corrupt";
        if (path === CGROUP_V1_MEMORY_LIMIT_PATH) return "9223372036854771712\n";
        return null;
      },
      getTotalMemBytes: () => 8 * GIB,
    });
    expect(v1SentinelToOs.profile).toBe("large");
    expect(v1SentinelToOs.source).toBe("os-totalmem");
    expect(v1SentinelToOs.detectedBytes).toBe(8 * GIB);
    expect(v1SentinelToOs.keepFullSpeedJit).toBe(true);

    const invalidHostFallback = resolveMemoryProfile({
      env: {},
      readTextFile: () => null,
      getTotalMemBytes: () => 0,
    });
    expect(invalidHostFallback.profile).toBe("micro");
    expect(invalidHostFallback.source).toBe("fallback");
    expect(invalidHostFallback.detectedBytes).toBeNull();
    expect(invalidHostFallback.useSmol).toBe(true);
    expect(invalidHostFallback.keepFullSpeedJit).toBe(true);
  });

  test("supports explicit/env overrides and fails closed on invalid profile values", () => {
    const explicit = resolveMemoryProfile({
      profile: " Large ",
      env: { INKADE_MEMORY_PROFILE: "micro" },
    });
    expect(explicit.profile).toBe("large");
    expect(explicit.source).toBe("explicit");
    expect(explicit.detectedBytes).toBeNull();

    const envOverride = resolveMemoryProfile({
      env: { INKADE_MEMORY_PROFILE: "MICRO" },
      getTotalMemBytes: () => 64 * GIB,
    });
    expect(envOverride.profile).toBe("micro");
    expect(envOverride.source).toBe("env");
    expect(envOverride.recommendedBunFlags).toEqual(["--smol"]);

    const explicitAutoOverridesEnv = resolveMemoryProfile({
      profile: "auto",
      env: { INKADE_MEMORY_PROFILE: "bogus" },
      readTextFile: () => null,
      getTotalMemBytes: () => 4 * GIB,
    });
    expect(explicitAutoOverridesEnv.profile).toBe("standard");
    expect(explicitAutoOverridesEnv.source).toBe("os-totalmem");

    expect(() => resolveMemoryProfile({ profile: "tiny" })).toThrow(/Invalid memory profile/);
    expect(() =>
      resolveMemoryProfile({ env: { INKADE_MEMORY_PROFILE: "ultra" } }),
    ).toThrow(/Invalid INKADE_MEMORY_PROFILE/);
  });

  test("exposes orthogonal compute concurrency fields per profile", () => {
    const micro = resolveMemoryProfile({ profile: "micro" });
    expect(micro.maxConcurrentComputeTotal).toBe(1);
    expect(micro.maxConcurrentBackgroundCompute).toBe(1);
    expect(micro.reservedInteractiveComputeSlots).toBe(0);

    const standard = resolveMemoryProfile({ profile: "standard" });
    expect(standard.maxConcurrentComputeTotal).toBe(2);
    expect(standard.maxConcurrentBackgroundCompute).toBe(1);
    expect(standard.reservedInteractiveComputeSlots).toBe(1);

    const large = resolveMemoryProfile({ profile: "large" });
    expect(large.maxConcurrentComputeTotal).toBe(4);
    expect(large.maxConcurrentBackgroundCompute).toBe(3);
    expect(large.reservedInteractiveComputeSlots).toBe(1);
  });

  test("maps threshold boundaries deterministically", () => {
    expect(selectMemoryProfileForBytes(MICRO_MEMORY_THRESHOLD_BYTES)).toBe("micro");
    expect(selectMemoryProfileForBytes(MICRO_MEMORY_THRESHOLD_BYTES + 1)).toBe("standard");
    expect(selectMemoryProfileForBytes(LARGE_MEMORY_THRESHOLD_BYTES - 1)).toBe("standard");
    expect(selectMemoryProfileForBytes(LARGE_MEMORY_THRESHOLD_BYTES)).toBe("large");
  });
});

describe("decoupled module dependency graphs", () => {
  test("pure leaf modules pull in zero db, hono, drizzle-orm, zod, or unpdf", async () => {
    const forbidden = [
      "@inkade/db",
      "packages/db",
      "node_modules/.bun/hono",
      "node_modules/.bun/drizzle-orm",
      "node_modules/.bun/zod",
      "node_modules/.bun/unpdf",
    ];
    for (const rel of [
      "apps/server/src/lib/runtime-env.ts",
      "apps/server/src/logger.ts",
      "apps/server/src/services/worker/task-kinds-pure.ts",
      "apps/server/src/services/blob/processor-errors.ts",
    ]) {
      const graph = await inspectEntrypointGraph(rel);
      expect(findForbidden(graph.inputs, forbidden)).toEqual([]);
    }
  });

  test("worker.ts drops db, hono, drizzle-orm, and ai transitively while P3 removes remaining zod/unpdf", async () => {
    const graph = await inspectEntrypointGraph("apps/server/src/worker.ts");
    // Direct imports of worker.ts must not pull @inkade/db, core root barrel, task-specs, hono, drizzle-orm, or ai.
    expect(
      findForbidden(graph.directImports, [
        "@inkade/db",
        "packages/db",
        "packages/core/src/index.ts",
        "task-specs.ts",
        "node_modules/.bun/hono",
        "node_modules/.bun/drizzle-orm",
        "node_modules/.bun/ai@",
      ]),
    ).toEqual([]);
    expect(graph.directImports.some((imp) => imp.includes("packages/core/src/worker-safe.ts"))).toBe(true);
    expect(graph.directImports.some((imp) => imp.includes("services/worker/task-kinds-pure.ts"))).toBe(true);
    // Transitive graph: db, hono, drizzle-orm, and ai must be completely absent already in P1a.
    // Remaining zod/unpdf enter transitively via worker-mode/remote-worker-*/task-executors and are scheduled for P3.
    expect(
      findForbidden(graph.inputs, [
        "@inkade/db",
        "packages/db",
        "node_modules/.bun/hono",
        "node_modules/.bun/drizzle-orm",
        "node_modules/.bun/ai@",
      ]),
    ).toEqual([]);
  });
});
