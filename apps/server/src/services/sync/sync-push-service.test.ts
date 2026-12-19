import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  type DocumentId,
  type InkadeEvent,
  type ProjectId,
  type TokenScope,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import type { ServerLogger } from "../../logger.ts";
import { isEventVisibleToScope } from "../../realtime/sse-hub.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import type { Principal } from "../../types.ts";
import { SyncPushService } from "./sync-push-service.ts";
import type { SyncBlobReader } from "./types.ts";

registerAutoCleanup();

function makeScopedTokenPrincipal(
  workspaceId: Principal["workspaceId"],
  tokenId: string,
  spaceIds: TokenScope["spaceIds"],
): Principal {
  const id = asApiTokenId(tokenId);
  return {
    kind: "token",
    tokenId: id,
    tokenName: tokenId,
    workspaceId,
    scope: {
      permission: "write",
      spaceIds,
      includeDescendants: true,
      denyHardDelete: true,
    },
    actorType: "agent",
    actorId: id,
  };
}

function createRecordingLogger(): {
  readonly logger: ServerLogger;
  readonly warnings: Array<{ readonly obj: unknown; readonly message: string }>;
} {
  const warnings: Array<{ readonly obj: unknown; readonly message: string }> = [];
  const logger = {
    warn: (obj: unknown, message?: string) => {
      warnings.push({ obj, message: message ?? "" });
    },
  } as unknown as ServerLogger;
  return { logger, warnings };
}

describe("SyncPushService project space resolution & logger fault handling", () => {
  test("project patch without inline spaceId resolves via getProjectById and scopes sync.poke", async () => {
    const harness = await createTestApp({ prefix: "inkade-sync-project-poke-", inMemory: true });
    const { kernel, services, sseHub } = harness.instance;
    const owner = makeOwnerPrincipal();
    const projectId = createClientDeterministicId(ID_PREFIXES.project) as ProjectId;
    await kernel.work.createProject(
      owner.workspaceId,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        name: "Scoped Poke Project",
        slug: "scoped-poke-project",
        keyPrefix: "SPP",
      },
      { id: projectId },
    );

    let getTaskByIdCalls = 0;
    let getProjectByIdCalls = 0;
    const origGetTaskById = kernel.work.getTaskById.bind(kernel.work);
    const origGetProjectById = kernel.work.getProjectById.bind(kernel.work);
    kernel.work.getTaskById = (...args) => {
      getTaskByIdCalls += 1;
      return origGetTaskById(...args);
    };
    kernel.work.getProjectById = (...args) => {
      getProjectByIdCalls += 1;
      return origGetProjectById(...args);
    };

    const pokes: Array<InkadeEvent<"sync.poke">> = [];
    sseHub.onPublish((event) => {
      if (event.type === "sync.poke") pokes.push(event);
    });

    const service = new SyncPushService({
      kernel,
      sseHub,
      documentService: services.document,
      outlineService: services.outline,
    });

    const researchToken = makeScopedTokenPrincipal(
      owner.workspaceId,
      "tok_project_research",
      [DEFAULT_SPACE_IDS.research],
    );
    const inboxToken = makeScopedTokenPrincipal(
      owner.workspaceId,
      "tok_project_inbox",
      [DEFAULT_SPACE_IDS.inbox],
    );

    const response = await service.push(researchToken, {
      clientId: "cli_project_poke",
      protocolVersion: 3,
      mutations: [
        {
          mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
          clientId: "cli_project_poke",
          clientSeq: 1,
          partitionKey: `project:${projectId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.patch",
            entityType: "project",
            entityId: projectId,
            patch: { name: "Scoped Poke Project Renamed" },
          },
        },
      ],
    });

    expect(response.results[0]?.status).toBe("applied");
    expect(getProjectByIdCalls).toBeGreaterThanOrEqual(1);
    expect(getTaskByIdCalls).toBe(0);
    expect(pokes).toHaveLength(1);
    const poke = pokes[0]!;
    expect(poke.payload.reason).toBe("sync_push");
    expect(
      (poke.payload as { readonly affectedSpaceIds?: readonly string[] }).affectedSpaceIds,
    ).toEqual([DEFAULT_SPACE_IDS.research]);

    const spaces = await kernel.getCachedWorkspaceSpaces(owner.workspaceId);
    expect(isEventVisibleToScope(poke, researchToken.scope, spaces)).toBe(true);
    expect(isEventVisibleToScope(poke, inboxToken.scope, spaces)).toBe(false);
  });

  test("logs staged blob cleanup failures through deps.logger instead of silently swallowing", async () => {
    const harness = await createTestApp({ prefix: "inkade-sync-blob-log-", inMemory: true });
    const { kernel, services, sseHub } = harness.instance;
    const owner = makeOwnerPrincipal();
    const { logger, warnings } = createRecordingLogger();
    const content = "# Blob cleanup warning test\n";
    const contentHash = sha256Hex(content);
    const releaseError = new Error("staged blob unlink failed");
    const blobReader: SyncBlobReader = {
      readAssembledUtf8: (key) =>
        Promise.resolve({
          markdown: content,
          receipt: { key, generation: "00000000-0000-4000-8000-000000000001" },
        }),
      releaseAssembledBlob: () => Promise.reject(releaseError),
    };

    const service = new SyncPushService({
      kernel,
      sseHub,
      documentService: services.document,
      outlineService: services.outline,
      blobReader,
      logger,
    });

    const docId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const response = await service.push(owner, {
      clientId: "cli_blob_cleanup_log",
      protocolVersion: 3,
      mutations: [
        {
          mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
          clientId: "cli_blob_cleanup_log",
          clientSeq: 1,
          partitionKey: `doc:${docId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: docId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Blob Cleanup Warning",
              contentBlobSha256: contentHash,
              tags: [],
              pinned: false,
            },
          },
        },
      ],
    });

    expect(response.results[0]?.status).toBe("applied");
    expect(warnings.some((entry) => entry.message.includes("assembled sync blob"))).toBe(true);
    expect(
      warnings.some((entry) => (entry.obj as { err?: unknown })?.err === releaseError),
    ).toBe(true);
  });

  test("atomic group backward scan supersedes daily redirect body only when a strictly later prose.patch targets that doc", async () => {
    const harness = await createTestApp({ prefix: "inkade-sync-superseded-", inMemory: true });
    const { kernel, services, sseHub } = harness.instance;
    const owner = makeOwnerPrincipal();
    const service = new SyncPushService({
      kernel,
      sseHub,
      documentService: services.document,
      outlineService: services.outline,
    });

    const dailyDate = "2026-12-15";
    const canonicalDailyId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const nowIso = new Date().toISOString();
    const seedRes = await service.push(owner, {
      clientId: "cli_daily_seed",
      protocolVersion: 3,
      mutations: [
        {
          mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
          clientId: "cli_daily_seed",
          clientSeq: 1,
          partitionKey: `daily:${dailyDate}`,
          createdAt: nowIso,
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: canonicalDailyId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "article",
              title: `Daily · ${dailyDate}`,
              dailyDate,
              contentMarkdown: "INITIAL_DAILY",
              tags: [],
              pinned: false,
            },
          },
        },
      ],
    });
    expect(seedRes.results[0]?.status).toBe("applied");
    const seededDaily = await kernel.proseTree.getDocumentById(owner.workspaceId, canonicalDailyId);
    expect(seededDaily).not.toBeNull();
    const baseVersion = seededDaily!.version;

    const localSupersededId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const localKeptId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const groupId = "grp_daily_superseded";

    const response = await service.push(owner, {
      clientId: "cli_daily_superseded",
      protocolVersion: 3,
      mutations: [
        {
          mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
          clientId: "cli_daily_superseded",
          clientSeq: 1,
          groupId,
          partitionKey: `daily:${dailyDate}`,
          createdAt: nowIso,
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: localSupersededId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "article",
              title: `Daily · ${dailyDate}`,
              dailyDate,
              contentMarkdown: "SHOULD_BE_SUPERSEDED",
              tags: [],
              pinned: false,
            },
          },
        },
        {
          mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
          clientId: "cli_daily_superseded",
          clientSeq: 2,
          groupId,
          partitionKey: `doc:${canonicalDailyId}`,
          createdAt: nowIso,
          op: {
            op: "prose.patch",
            documentId: localSupersededId,
            baseVersion,
            baseContentSha256: sha256Hex("INITIAL_DAILY"),
            contentMarkdown: "AUTHORITATIVE_PATCH",
            contentSha256: sha256Hex("AUTHORITATIVE_PATCH"),
            referencedAttachmentIds: [],
          },
        },
        {
          mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
          clientId: "cli_daily_superseded",
          clientSeq: 3,
          groupId,
          partitionKey: `daily:${dailyDate}`,
          createdAt: nowIso,
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: localKeptId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "article",
              title: `Daily · ${dailyDate}`,
              dailyDate,
              contentMarkdown: "KEPT_AFTER_PATCH",
              tags: [],
              pinned: false,
            },
          },
        },
      ],
    });

    expect(
      response.results.map((r) => ({ status: r.status, errorCode: r.errorCode, errorMessage: r.errorMessage })),
    ).toEqual([
      { status: "redirected", errorCode: undefined, errorMessage: undefined },
      { status: "applied", errorCode: undefined, errorMessage: undefined },
      { status: "redirected", errorCode: undefined, errorMessage: undefined },
    ]);
    const updatedDaily = await kernel.proseTree.getDocumentById(owner.workspaceId, canonicalDailyId);
    expect(updatedDaily?.contentMarkdown).toContain("AUTHORITATIVE_PATCH");
    expect(updatedDaily?.contentMarkdown).toContain("KEPT_AFTER_PATCH");
    expect(updatedDaily?.contentMarkdown).not.toContain("SHOULD_BE_SUPERSEDED");
  });
});
