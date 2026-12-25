import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { asSpaceId, InkadeError } from "@inkade/core";
import type { ServerMemoryDiagnosticsSnapshot } from "@inkade/core/contracts";
import {
  CGROUP_V1_MEMORY_LIMIT_PATH,
  CGROUP_V2_MEMORY_MAX_PATH,
  resolveMemoryProfile,
} from "./memory-profile.ts";
import {
  CGROUP_V1_MEMORY_MAX_USAGE_PATH,
  CGROUP_V1_MEMORY_USAGE_PATH,
  CGROUP_V2_MEMORY_CURRENT_PATH,
  CGROUP_V2_MEMORY_PEAK_PATH,
  collectMemoryDiagnostics,
  formatMemoryDiagnosticsLogSummary,
  parseCgroupMemoryUsageBytes,
  parseProcRssAnonBytes,
  PROC_SELF_STATUS_PATH,
} from "./memory-diagnostics.ts";
import type { ComputeRunnerDiagnostics } from "../services/compute/compute-job-runner.ts";
import { registerAdminRoutes } from "../routes/v1/admin.ts";
import { createExecutionContext } from "../application/execution-context.ts";
import type { InkadeServices } from "../services/index.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import type { InkadeAppEnv, Principal } from "../types.ts";

registerAutoCleanup();

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

function makeSampleComputeDiagnostics(
  overrides: Partial<ComputeRunnerDiagnostics> = {},
): ComputeRunnerDiagnostics {
  return {
    active: 1,
    activeByPriority: { interactive: 1, background: 0, export: 0 },
    queueDepth: 2,
    queueDepthByPriority: { interactive: 0, background: 1, export: 1 },
    maxConcurrentComputeTotal: 2,
    reservedInteractiveComputeSlots: 1,
    maxConcurrentBackgroundCompute: 1,
    queueWaitMs: { count: 3, totalMs: 45.5, maxMs: 25.5, lastMs: 12 },
    busyRejections: 1,
    tasksByKind: {
      pdf: { started: 2, succeeded: 1, failed: 1 },
      parse: { started: 5, succeeded: 4, failed: 1 },
      export: { started: 1, succeeded: 1, failed: 0 },
    },
    outcomes: {
      cancelled: 1,
      queueTimeouts: 0,
      execTimeouts: 1,
      oomKills: 0,
      resourceLimits: 1,
      processFailures: 0,
      fallbacks: 2,
    },
    lastFallbackReason: "token_counting_bpe_to_estimate",
    fallbackReasons: {
      resource_limit: 1,
      token_counting_bpe_to_estimate: 2,
    },
    kills: 1,
    last5PeaksMb: [12.5, 18.2],
    staging: {
      dir: "/var/lib/inkade/secret-data-dir/compute-staging",
      lastCleanupAt: "2026-12-25T09:00:00.000Z",
      lastCleanupMs: 1.5,
      lastCleanupRemoved: 3,
    },
    ...overrides,
  };
}

function makeFakeMemoryUsage(rss: number): NodeJS.MemoryUsage {
  return {
    rss,
    heapTotal: 64 * MIB,
    heapUsed: 32 * MIB,
    external: 4 * MIB,
    arrayBuffers: 2 * MIB,
  };
}

function createStandaloneAdminApp(
  principal: Principal,
  getMemoryDiagnostics?: () => ServerMemoryDiagnosticsSnapshot,
): Hono<InkadeAppEnv> {
  const app = new Hono<InkadeAppEnv>();
  app.use("*", async (c, next) => {
    c.set("principal", principal);
    c.set("workspaceId", principal.workspaceId);
    c.set("execCtx", createExecutionContext({ transport: "rest" }));
    await next();
  });
  app.onError((err, c) => {
    if (err instanceof InkadeError) {
      return c.json(
        { error: { code: err.code, message: err.message } },
        err.httpStatus as 403 | 503,
      );
    }
    return c.json({ error: { code: "INTERNAL_ERROR", message: err.message } }, 500);
  });
  registerAdminRoutes(app, {} as InkadeServices, getMemoryDiagnostics);
  return app;
}

describe("memory-diagnostics parsers and collector", () => {
  test("parses Linux /proc/self/status RssAnon and cgroup usage payloads safely", () => {
    const status = [
      "Name:\tbun",
      "VmRSS:\t  102400 kB",
      "RssAnon:\t  65536 kB",
      "RssFile:\t  36864 kB",
    ].join("\n");
    expect(parseProcRssAnonBytes(status)).toBe(65_536 * 1024);
    expect(parseProcRssAnonBytes("RssAnon:\t100 kB\r\n")).toBe(100 * 1024);
    expect(parseProcRssAnonBytes("RssAnon:\n123 kB")).toBeNull();
    expect(parseProcRssAnonBytes("RssAnon: 123\nkB")).toBeNull();
    expect(parseProcRssAnonBytes("Name:\tbun\nVmRSS:\t1024 kB\n")).toBeNull();
    expect(parseProcRssAnonBytes("RssAnon: -1 kB")).toBeNull();
    expect(parseProcRssAnonBytes("RssAnon: 99999999999999999999 kB")).toBeNull();
    expect(parseProcRssAnonBytes(null)).toBeNull();

    expect(parseCgroupMemoryUsageBytes("0\n")).toBe(0);
    expect(parseCgroupMemoryUsageBytes("536870912\n")).toBe(512 * MIB);
    expect(parseCgroupMemoryUsageBytes("max")).toBeNull();
    expect(parseCgroupMemoryUsageBytes("-10")).toBeNull();
    expect(parseCgroupMemoryUsageBytes("abc")).toBeNull();
    expect(parseCgroupMemoryUsageBytes(undefined)).toBeNull();
  });

  test("collects Linux proc + cgroup v2 metrics, caches, and omits staging.dir", () => {
    const profile = resolveMemoryProfile({
      profile: "standard",
    });
    const snapshot = collectMemoryDiagnostics({
      memoryProfile: profile,
      computeJobRunner: { getDiagnostics: () => makeSampleComputeDiagnostics() },
      semanticSearch: {
        getCacheDiagnostics: () => ({
          centroidCacheEntries: 12,
          centroidCacheBytes: 4096,
        }),
        vectorIndex: {
          getStats: () => ({
            slots: 2,
            chunks: 40,
            estBytes: 81_920,
            maxBytes: 256 * MIB,
            degradedCount: 0,
          }),
        },
      },
      platform: "linux",
      execArgv: ["--smol"],
      getMemoryUsage: () => makeFakeMemoryUsage(128 * MIB),
      getUptimeSec: () => 42.346,
      getTokenCountingMode: () => "bpe",
      nowIso: () => "2026-12-25T10:00:00.000Z",
      readTextFile: (path) => {
        if (path === PROC_SELF_STATUS_PATH) return "RssAnon:\t40960 kB\n";
        if (path === CGROUP_V2_MEMORY_CURRENT_PATH) return `${256 * MIB}\n`;
        if (path === CGROUP_V2_MEMORY_PEAK_PATH) return `${384 * MIB}\n`;
        if (path === CGROUP_V2_MEMORY_MAX_PATH) return `${2 * GIB}\n`;
        return null;
      },
    });

    expect(snapshot.collectedAt).toBe("2026-12-25T10:00:00.000Z");
    expect(snapshot.process).toEqual({
      rssBytes: 128 * MIB,
      anonBytes: 40_960 * 1024,
      heapUsedBytes: 32 * MIB,
      heapTotalBytes: 64 * MIB,
      externalBytes: 4 * MIB,
      arrayBuffersBytes: 2 * MIB,
      uptimeSec: 42.35,
    });
    expect(snapshot.cgroup).toEqual({
      memoryCurrentBytes: 256 * MIB,
      memoryPeakBytes: 384 * MIB,
      memoryLimitBytes: 2 * GIB,
    });
    expect(snapshot.runtime).toEqual({
      memoryProfile: {
        profile: "standard",
        source: "explicit",
        detectedBytes: null,
        useSmol: false,
        hasSmolFlag: true,
      },
      tokenCountingMode: "bpe",
    });
    expect(snapshot.caches).toEqual({
      centroidCacheEntries: 12,
      centroidCacheBytes: 4096,
      vectorIndexSlots: 2,
      vectorIndexChunks: 40,
      vectorIndexEstBytes: 81_920,
      vectorIndexMaxBytes: 256 * MIB,
      vectorIndexDegradedCount: 0,
    });
    expect("dir" in snapshot.compute.staging).toBe(false);
    expect(JSON.stringify(snapshot)).not.toContain("/var/lib/inkade");
    expect(snapshot.compute.queueWaitMs).toEqual({ count: 3, totalMs: 45.5, maxMs: 25.5, lastMs: 12 });
    expect(snapshot.compute.tasksByKind.parse).toEqual({ started: 5, succeeded: 4, failed: 1 });
    expect(snapshot.compute.outcomes.fallbacks).toBe(2);
    expect(snapshot.compute.lastFallbackReason).toBe("token_counting_bpe_to_estimate");

    expect(formatMemoryDiagnosticsLogSummary(snapshot)).toEqual({
      rssMb: 128,
      anonMb: 40,
      cgroupPeakMb: 384,
      compute: {
        tasksByKind: snapshot.compute.tasksByKind,
        outcomes: snapshot.compute.outcomes,
      },
    });
  });

  test("falls back from cgroup v2 to v1 and returns nulls cleanly on macOS / ENOENT", () => {
    const profile = resolveMemoryProfile({ profile: "micro" });
    const v1Snapshot = collectMemoryDiagnostics({
      memoryProfile: profile,
      computeJobRunner: { getDiagnostics: () => makeSampleComputeDiagnostics() },
      platform: "linux",
      execArgv: [],
      getMemoryUsage: () => makeFakeMemoryUsage(96 * MIB),
      getUptimeSec: () => 5,
      getTokenCountingMode: () => "estimate",
      readTextFile: (path) => {
        if (path === CGROUP_V1_MEMORY_USAGE_PATH) return `${100 * MIB}\n`;
        if (path === CGROUP_V1_MEMORY_MAX_USAGE_PATH) return `${200 * MIB}\n`;
        if (path === CGROUP_V1_MEMORY_LIMIT_PATH) return `${GIB}\n`;
        return null;
      },
    });
    expect(v1Snapshot.process.anonBytes).toBeNull();
    expect(v1Snapshot.cgroup).toEqual({
      memoryCurrentBytes: 100 * MIB,
      memoryPeakBytes: 200 * MIB,
      memoryLimitBytes: GIB,
    });

    const macSnapshot = collectMemoryDiagnostics({
      memoryProfile: profile,
      computeJobRunner: { getDiagnostics: () => makeSampleComputeDiagnostics() },
      platform: "darwin",
      execArgv: [],
      getMemoryUsage: () => makeFakeMemoryUsage(80 * MIB),
      getUptimeSec: () => 1,
      getTokenCountingMode: () => "estimate",
      procStatusPath: "/nonexistent/inkade-proc-status",
      cgroupV2CurrentPath: "/nonexistent/cgroup-v2-current",
      cgroupV2PeakPath: "/nonexistent/cgroup-v2-peak",
      cgroupV2MaxPath: "/nonexistent/cgroup-v2-max",
      cgroupV1UsagePath: "/nonexistent/cgroup-v1-usage",
      cgroupV1MaxUsagePath: "/nonexistent/cgroup-v1-max-usage",
      cgroupV1LimitPath: "/nonexistent/cgroup-v1-limit",
    });
    expect(macSnapshot.process.anonBytes).toBeNull();
    expect(macSnapshot.cgroup).toEqual({
      memoryCurrentBytes: null,
      memoryPeakBytes: null,
      memoryLimitBytes: null,
    });
    expect(macSnapshot.caches).toBeUndefined();
    expect(formatMemoryDiagnosticsLogSummary(macSnapshot).anonMb).toBeNull();
    expect(formatMemoryDiagnosticsLogSummary(macSnapshot).cgroupPeakMb).toBeNull();
  });
});

describe("GET /api/v1/admin/memory-diagnostics", () => {
  test("owner receives 200 with full diagnostics and zero leaked host paths; scoped tokens get 403", async () => {
    const harness = await createTestApp({
      prefix: "inkade-mem-diag-http-",
      localAutoAuth: true,
    });
    try {
      const directSnapshot = harness.instance.getMemoryDiagnostics();
      expect(directSnapshot.process.rssBytes).toBeGreaterThan(0);

      const ownerRes = await harness.instance.app.request(
        "http://localhost/api/v1/admin/memory-diagnostics",
      );
      expect(ownerRes.status).toBe(200);
      const rawText = await ownerRes.text();
      expect(rawText).not.toContain(harness.dataDir);
      expect(rawText).not.toContain("compute-staging");

      const body = JSON.parse(rawText) as ServerMemoryDiagnosticsSnapshot;
      expect(body.process.rssBytes).toBeGreaterThan(0);
      expect("anonBytes" in body.process).toBe(true);
      expect("memoryCurrentBytes" in body.cgroup).toBe(true);
      expect("memoryPeakBytes" in body.cgroup).toBe(true);
      expect("memoryLimitBytes" in body.cgroup).toBe(true);
      expect(body.runtime.memoryProfile.profile).toBeTruthy();
      expect(body.runtime.tokenCountingMode).toBeTruthy();
      expect("dir" in body.compute.staging).toBe(false);
      // Real SemanticSearchService must report O(1) centroid cache stats (never omitted).
      expect(Number.isInteger(body.caches?.centroidCacheEntries)).toBe(true);
      expect(body.caches?.centroidCacheEntries).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(body.caches?.centroidCacheBytes)).toBe(true);
      expect(body.caches?.centroidCacheBytes).toBeGreaterThanOrEqual(0);
      const ownerPrincipal = makeOwnerPrincipal();
      const firstDoc = await harness.instance.services.document.createDocument(ownerPrincipal, {
        spaceId: asSpaceId("spc_research"),
        kind: "article",
        title: "Centroid diagnostic A",
        contentMarkdown: "Memory diagnostics centroid cache verification alpha.",
        tags: [],
      });
      const secondDoc = await harness.instance.services.document.createDocument(ownerPrincipal, {
        spaceId: asSpaceId("spc_research"),
        kind: "article",
        title: "Centroid diagnostic B",
        contentMarkdown: "Memory diagnostics centroid cache verification beta.",
        tags: [],
      });
      await harness.instance.services.semanticSearch.indexDocument(firstDoc);
      await harness.instance.services.semanticSearch.indexDocument(secondDoc);
      await harness.instance.services.semanticSearch.getRelatedDocuments(
        ownerPrincipal,
        firstDoc.id,
        5,
      );
      const populatedRes = await harness.instance.app.request(
        "http://localhost/api/v1/admin/memory-diagnostics",
      );
      expect(populatedRes.status).toBe(200);
      const populatedBody = (await populatedRes.json()) as ServerMemoryDiagnosticsSnapshot;
      expect(Number.isInteger(populatedBody.caches?.centroidCacheEntries)).toBe(true);
      expect(populatedBody.caches?.centroidCacheEntries).toBeGreaterThan(0);
      expect(Number.isInteger(populatedBody.caches?.centroidCacheBytes)).toBe(true);
      expect(populatedBody.caches?.centroidCacheBytes).toBeGreaterThan(0);
      expect(body.compute.tasksByKind).toEqual({
        pdf: { started: 0, succeeded: 0, failed: 0 },
        parse: { started: 0, succeeded: 0, failed: 0 },
        export: { started: 0, succeeded: 0, failed: 0 },
      });
      expect(body.compute.outcomes).toEqual({
        cancelled: 0,
        queueTimeouts: 0,
        execTimeouts: 0,
        oomKills: 0,
        resourceLimits: 0,
        processFailures: 0,
        fallbacks: 0,
      });

      const restrictedTokenCases = [
        await harness.instance.services.token.createToken(ownerPrincipal, {
          name: "read-all",
          scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
        }),
        await harness.instance.services.token.createToken(ownerPrincipal, {
          name: "admin-deny-hard-delete",
          scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
        }),
        await harness.instance.services.token.createToken(ownerPrincipal, {
          name: "scoped-admin-space",
          scope: { permission: "admin", spaceIds: [asSpaceId("spc_research")], includeDescendants: true, denyHardDelete: true },
        }),
        await harness.instance.services.token.createToken(ownerPrincipal, {
          name: "scoped-admin-tag",
          scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: true, tagAllowlist: ["work"] },
        }),
      ];
      for (const created of restrictedTokenCases) {
        const res = await harness.instance.app.request(
          "http://localhost/api/v1/admin/memory-diagnostics",
          {
            headers: { authorization: `Bearer ${created.rawToken}` },
          },
        );
        expect(res.status).toBe(403);
        const errBody = (await res.json()) as { readonly error?: { readonly code?: string } };
        expect(errBody.error?.code).toBe("FORBIDDEN");
      }

      const unrestrictedAdminToken = await harness.instance.services.token.createToken(
        ownerPrincipal,
        {
          name: "unrestricted-admin",
          scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
        },
      );
      const allowedTokenRes = await harness.instance.app.request(
        "http://localhost/api/v1/admin/memory-diagnostics",
        {
          headers: { authorization: `Bearer ${unrestrictedAdminToken.rawToken}` },
        },
      );
      expect(allowedTokenRes.status).toBe(200);
    } finally {
      await harness.cleanup();
    }
  });

  test("rejects non-admin human roles and fails closed when provider is absent", async () => {
    const viewerApp = createStandaloneAdminApp(makeOwnerPrincipal({ workspaceRole: "viewer" }));
    const viewerRes = await viewerApp.request("http://localhost/admin/memory-diagnostics");
    expect(viewerRes.status).toBe(403);
    expect(((await viewerRes.json()) as { error?: { code?: string } }).error?.code).toBe(
      "FORBIDDEN",
    );

    const editorApp = createStandaloneAdminApp(makeOwnerPrincipal({ workspaceRole: "editor" }));
    const editorRes = await editorApp.request("http://localhost/admin/memory-diagnostics");
    expect(editorRes.status).toBe(403);
    expect(((await editorRes.json()) as { error?: { code?: string } }).error?.code).toBe(
      "FORBIDDEN",
    );

    const deniedEntityTypeToken = createStandaloneAdminApp(
      makeScopedPrincipal({ permission: "admin", spaceIds: "*", allowedEntityTypes: ["document"] }),
    );
    const entityRes = await deniedEntityTypeToken.request(
      "http://localhost/admin/memory-diagnostics",
    );
    expect(entityRes.status).toBe(403);

    const missingProviderApp = createStandaloneAdminApp(makeOwnerPrincipal());
    const missingRes = await missingProviderApp.request(
      "http://localhost/admin/memory-diagnostics",
    );
    expect(missingRes.status).toBe(503);
    expect(((await missingRes.json()) as { error?: { code?: string } }).error?.code).toBe(
      "SERVICE_UNAVAILABLE",
    );
  });
});
