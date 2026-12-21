import { afterEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityChunkId,
  asSpaceId,
  asWorkspaceId,
  ERROR_HTTP_STATUS,
  InkadeError,
  type InkadeErrorCode,
  type Space,
} from "@inkade/core";
import { DEFAULT_LOCAL_OWNER_ID, DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { BoundedLruCache } from "./lib/bounded-cache.ts";
import { safeJsonForInlineScript } from "./lib/inline-script.ts";
import { MCP_ERROR_POLICY, mcpFailure } from "./mcp/errors.ts";
import {
  projectEntityByPolicy,
  projectSpaceForMcp,
  SPACE_MCP_FIELD_POLICY,
  type McpFieldProjectionPolicy,
} from "./mcp/projections.ts";
import { ARTIFACT_SOURCE_HANDLERS } from "./services/artifact/source-handlers.ts";
import type { ArtifactSourceKind } from "./services/artifact/types.ts";
import { DocumentService } from "./services/document-service.ts";
import { cleanupAllTestServers, startTestServer } from "./test/harness.ts";
import type { Principal } from "./types.ts";

afterEach(cleanupAllTestServers);

function makeOwnerPrincipal(): Principal {
  return {
    kind: "user",
    userId: DEFAULT_LOCAL_OWNER_ID,
    actorType: "human",
    actorId: DEFAULT_LOCAL_OWNER_ID,
    workspaceId: DEFAULT_WORKSPACE_ID,
    workspaceRole: "owner",
    scope: {
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
      allowGovernanceMutation: true,
    },
  };
}

describe("server MCP projection, param validation, cache & lifecycle contracts", () => {
  test("projectEntityByPolicy and MCP projection tables dynamically drive field visibility at runtime", () => {
    const sampleSpace: Space = {
      id: asSpaceId("spc_contract_1"),
      workspaceId: asWorkspaceId("ws_secret_internal"),
      parentId: null,
      slug: "research",
      name: "Research",
      icon: "microscope",
      color: "#2563eb",
      defaultKind: "article",
      sortOrder: 2,
      archivedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
      guidanceDocId: null,
    };

    const customPolicy: Record<keyof Space, McpFieldProjectionPolicy> = {
      ...SPACE_MCP_FIELD_POLICY,
    };
    const conciseBaseline = projectEntityByPolicy(sampleSpace, customPolicy, "concise");
    expect(conciseBaseline).toEqual({
      id: "spc_contract_1",
      parentId: null,
      slug: "research",
      name: "Research",
      icon: "microscope",
      color: "#2563eb",
      defaultKind: "article",
      guidanceDocId: null,
      sortOrder: 2,
      archivedAt: null,
    });
    expect("workspaceId" in conciseBaseline).toBe(false);
    expect("createdAt" in conciseBaseline).toBe(false);

    // Runtime mutation of the shared policy table must immediately change projectSpaceForMcp output.
    const mutablePolicy = SPACE_MCP_FIELD_POLICY as Record<
      keyof Space,
      McpFieldProjectionPolicy
    >;
    const originalIconRule = mutablePolicy.icon;
    const originalCreatedAtRule = mutablePolicy.createdAt;
    const spacePaths = new Map([[sampleSpace.id, "research"]]);
    try {
      mutablePolicy.icon = "omitted:test_hidden";
      mutablePolicy.createdAt = "concise";

      const mutatedConcise = projectSpaceForMcp(sampleSpace, spacePaths, "concise");
      expect("icon" in mutatedConcise).toBe(false);
      expect(mutatedConcise.createdAt).toBe("2026-01-01T00:00:00.000Z");

      const mutatedDetailed = projectSpaceForMcp(sampleSpace, spacePaths, "detailed");
      expect("icon" in mutatedDetailed).toBe(false);
      expect(mutatedDetailed.updatedAt).toBe("2026-01-02T00:00:00.000Z");
    } finally {
      mutablePolicy.icon = originalIconRule;
      mutablePolicy.createdAt = originalCreatedAtRule;
    }
  });

  test("zValidate('param') rejects wrong-prefix or invalid IDs with HTTP 400 across core routes", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-w2-params-" });

    const invalidCases: ReadonlyArray<readonly [string, string]> = [
      ["GET", "/api/v1/documents/spc_wrongprefix"],
      ["GET", "/api/v1/spaces/doc_wrongprefix"],
      ["GET", "/api/v1/artifacts/doc_wrongprefix"],
      ["GET", "/api/v1/briefings/jobs/doc_wrongprefix"],
      ["POST", "/api/v1/briefings/runs/not_a_run_id/dismiss"],
      ["POST", "/api/v1/outline-nodes/doc_wrongprefix/move"],
    ];

    for (const [method, path] of invalidCases) {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        ...(method === "POST"
          ? {
              headers: { "content-type": "application/json" },
              body: "{}",
            }
          : {}),
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { readonly error?: { readonly code?: string } };
      expect(body.error?.code).toBe("VALIDATION_ERROR");
    }
  });

  test("ARTIFACT_SOURCE_HANDLERS covers every ArtifactSourceKind", () => {
    const expectedKinds: readonly ArtifactSourceKind[] = [
      "attachment",
      "document",
      "inkade_view",
    ];
    expect(Object.keys(ARTIFACT_SOURCE_HANDLERS).sort()).toEqual([...expectedKinds].sort());
    for (const kind of expectedKinds) {
      expect(typeof ARTIFACT_SOURCE_HANDLERS[kind].assertAccess).toBe("function");
      expect(typeof ARTIFACT_SOURCE_HANDLERS[kind].resolveSnapshot).toBe("function");
    }
  });

  test("MCP_ERROR_POLICY covers all InkadeErrorCodes and drives mcpFailure output", () => {
    const allCodes = Object.keys(ERROR_HTTP_STATUS) as InkadeErrorCode[];
    expect(Object.keys(MCP_ERROR_POLICY).sort()).toEqual([...allCodes].sort());

    for (const code of allCodes) {
      const policy = MCP_ERROR_POLICY[code];
      expect(policy.fix.trim().length).toBeGreaterThan(0);
      expect(policy.executionStatus).toBe(code === "INTERNAL_ERROR" ? "unknown" : "not_executed");

      const failure = mcpFailure(new InkadeError(code, `Synthetic ${code}`));
      expect(failure.isError).toBe(true);
      const parsed = JSON.parse(failure.content[0]!.text) as {
        readonly error: { readonly code: string; readonly fix: string; readonly message: string };
        readonly executionStatus: string;
      };
      expect(parsed.error.code).toBe(code);
      expect(parsed.error.fix).toBe(policy.fix);
      expect(parsed.executionStatus).toBe(policy.executionStatus);
    }
  });

  test("BoundedLruCache enforces LRU capacity eviction and TTL expiration", () => {
    let nowMs = 1_000;
    const evictions: Array<{ readonly key: string; readonly reason: "expired" | "capacity" }> = [];

    const cache = new BoundedLruCache<string, number>({
      maxEntries: 2,
      ttlMs: 500,
      pruneThrottleMs: 0,
      now: () => nowMs,
      onEvict: (key, _value, reason) => {
        evictions.push({ key, reason });
      },
    });

    cache.set("a", 1);
    cache.set("b", 2);
    expect(cache.get("a", { touchLru: true })).toBe(1);

    cache.set("c", 3);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(1);
    expect(cache.get("c")).toBe(3);
    expect(evictions).toContainEqual({ key: "b", reason: "capacity" });

    nowMs = 1_600;
    expect(cache.get("a")).toBeUndefined();
    expect(evictions).toContainEqual({ key: "a", reason: "expired" });
    expect(cache.take("c")).toBeUndefined();
    cache.clear();
    expect(cache.size).toBe(0);
  });

  test("BriefingService serializes overlapping runJobNow and executeScheduledJob runs per jobId", async () => {
    let activeCalls = 0;
    let maxConcurrentCalls = 0;
    let invocationCount = 0;

    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-w2-briefing-lock-",
      enableBriefingScheduler: false,
      briefingTransport: {
        generateBriefingText: async () => {
          invocationCount += 1;
          activeCalls += 1;
          maxConcurrentCalls = Math.max(maxConcurrentCalls, activeCalls);
          await Bun.sleep(45);
          activeCalls -= 1;
          return { text: `Digest run #${invocationCount}` };
        },
      },
    });

    const sdk = createInkadeClient({ baseUrl });
    const token = await sdk.tokens.create({
      name: "briefing-lock-owner",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox, DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: token.rawToken });

    const job = await scopedSdk.briefings.createJob({
      name: "Serialized Digest",
      cronExpr: "0 8 * * *",
      timezone: "UTC",
      executionPath: "builtin_rag",
      promptTemplate: "Summarize inbox updates cleanly.",
      sources: {
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeClipsLastDays: 30,
        includeRssFeeds: false,
        includeTasks: false,
        contextPackIds: [],
        maxItemsPerSource: 10,
      },
      target: {
        mode: "daily_section",
        sectionHeading: "## Serialized Digest",
      },
      enabled: true,
    });

    const ownerPrincipal = makeOwnerPrincipal();
    await Promise.all([
      instance.services.briefing.runJobNow(ownerPrincipal, job.id),
      instance.services.briefing.runJobNow(ownerPrincipal, job.id),
      instance.services.briefing.executeScheduledJob(DEFAULT_WORKSPACE_ID, job.id),
    ]);

    expect(maxConcurrentCalls).toBe(1);
    expect(invocationCount).toBe(3);

    const runs = await sdk.briefings.listRuns({ jobId: job.id });
    expect(runs).toHaveLength(3);
    expect(runs.every((run) => run.status === "succeeded")).toBe(true);
  });

  test("safeJsonForInlineScript escapes HTML delimiters and JS line separators cleanly", () => {
    const rawPayload = {
      xss: "</script><script>alert(1)&\"'</script>",
      separators: "line\u2028break\u2029here",
    };
    const serialized = safeJsonForInlineScript(rawPayload);

    expect(serialized).not.toContain("</script>");
    expect(serialized).not.toContain("<");
    expect(serialized).not.toContain(">");
    expect(serialized).not.toContain("&");
    expect(serialized).not.toContain("\u2028");
    expect(serialized).not.toContain("\u2029");
    expect(serialized).toContain("\\u003c");
    expect(serialized).toContain("\\u003e");
    expect(serialized).toContain("\\u0026");
    expect(serialized).toContain("\\u2028");
    expect(serialized).toContain("\\u2029");

    const roundTripped = JSON.parse(serialized) as typeof rawPayload;
    expect(roundTripped).toEqual(rawPayload);
  });

  test("legacy acknowledge-silent route and DocumentService shim are removed in favor of read-agent-update", async () => {
    const prototypeDescriptor = Object.getOwnPropertyDescriptor(
      DocumentService.prototype,
      "acknowledgeSilent",
    );
    expect(prototypeDescriptor).toBeUndefined();

    const { baseUrl } = await startTestServer({ prefix: "inkade-w2-ack-silent-" });
    const ownerSdk = createInkadeClient({ baseUrl });
    const agent = await ownerSdk.tokens.create({
      name: "ack-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.inbox, DEFAULT_SPACE_IDS.daily],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const agentSdk = createInkadeClient({ baseUrl, token: agent.rawToken });
    const createdByAgent = await agentSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Agent Draft",
      contentMarkdown: "Initial body",
    });
    expect(createdByAgent.unreadAgentUpdate).toBe(true);

    const legacyRes = await fetch(
      `${baseUrl}/api/v1/documents/${createdByAgent.id}/acknowledge-silent`,
      { method: "POST" },
    );
    expect(legacyRes.status).toBe(404);

    const ackedDoc = await ownerSdk.documents.markAgentUpdateRead(createdByAgent.id);
    expect(ackedDoc.unreadAgentUpdate).toBe(false);
  });

  test("app.close() disposes wake waiters and clears semanticSearch Orama index cleanly", async () => {
    const harness = await startTestServer({ prefix: "inkade-w2-dispose-" });
    const ownerPrincipal = makeOwnerPrincipal();

    await harness.instance.services.semanticSearch.oramaIndex.replaceWorkspaceIndex(
      DEFAULT_WORKSPACE_ID,
      "local:test-model",
      4,
      [
        {
          chunk: {
            id: asEntityChunkId("chk_close_test"),
            workspaceId: DEFAULT_WORKSPACE_ID,
            spaceId: DEFAULT_SPACE_IDS.inbox,
            scopeRootType: "document",
            scopeRootId: asDocumentId("doc_close_test"),
            entityType: "document",
            entityId: asDocumentId("doc_close_test"),
            chunkIndex: 0,
            headingPath: "Close Test",
            tokenCount: 4,
            snippet: "Ephemeral vector slot entry",
            contentText: "Ephemeral vector slot entry",
            contentHash: "hash_close_test",
            trustTier: "owner_authored",
            trashedAt: null,
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
          title: "Close Test",
          kind: "article",
          tags: [],
          vector: [1, 0, 0, 0],
        },
      ],
    );
    expect(
      harness.instance.services.semanticSearch.oramaIndex.hasAnyHydratedForModel(
        DEFAULT_WORKSPACE_ID,
        "local:test-model",
      ),
    ).toBe(true);

    const ac = new AbortController();
    let settledEarly = false;
    const waitPromise = harness.instance.services.wake
      .waitWakeEvents(ownerPrincipal, { timeoutMs: 30_000 }, ac.signal)
      .then((events) => {
        settledEarly = true;
        return events;
      });

    await Bun.sleep(20);
    await harness.server.stop(true);
    harness.instance.close();

    const result = await waitPromise;
    expect(settledEarly).toBe(true);
    expect(result).toEqual([]);
    expect(
      harness.instance.services.semanticSearch.oramaIndex.hasAnyHydratedForModel(
        DEFAULT_WORKSPACE_ID,
        "local:test-model",
      ),
    ).toBe(false);
  });
});
