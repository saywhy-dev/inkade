import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  SYNC_MAX_PROTOCOL_VERSION,
  syncPushResponseSchema,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { buildScopedIdempotencyClientKey } from "./sync-push-aliases.ts";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../test/harness.ts";

registerAutoCleanup();

describe("sync_applied_mutations.result_json internal slimming", () => {
  test("stores slim_v1 for >64 KiB entities, hydrates only matching version on replay, and leaves <=64 KiB intact", async () => {
    const { instance } = await createTestApp();
    const owner = makeOwnerPrincipal();
    const clientId = "cli_slim_result";
    const scopedKey = buildScopedIdempotencyClientKey(owner, clientId);

    const largeBody = `# Large Sync Doc\n\n${"large_body_segment ".repeat(4_500)}`;
    expect(largeBody.length).toBeGreaterThan(70_000);
    const largeDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const largeMutId = "mut_large_upsert";

    const largeReq = {
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      clientId,
      mutations: [
        {
          mutationId: largeMutId,
          clientId,
          clientSeq: 1,
          partitionKey: `doc:${largeDocId}`,
          createdAt: "2026-12-21T00:00:00.000Z",
          op: {
            op: "object.upsert" as const,
            entityType: "document" as const,
            entityId: largeDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article" as const,
              title: "Large Doc",
              contentMarkdown: largeBody,
              tags: ["slim"],
              pinned: false,
            },
          },
        },
      ],
    };

    const firstPush = await instance.services.syncPush.push(owner, largeReq);
    expect(syncPushResponseSchema.parse(firstPush)).toBeTruthy();
    expect(firstPush.results[0]?.status).toBe("applied");

    // Stored SQLite result_json must be tiny (< 4 KiB) and never leak internal markers over wire.
    const storedLarge = await instance.kernel.syncAudit.getAppliedMutation(
      owner.workspaceId,
      scopedKey,
      largeMutId,
    );
    expect(storedLarge).not.toBeNull();
    expect(Buffer.byteLength(storedLarge!.resultJson, "utf8")).toBeLessThan(4_096);

    // Unchanged version replay re-hydrates matching entity and passes strict wire schema.
    const replaySameVersion = await instance.services.syncPush.push(owner, largeReq);
    const parsedSame = syncPushResponseSchema.parse(replaySameVersion);
    expect(parsedSame.results[0]?.status).toBe("applied");
    if (parsedSame.results[0]?.status === "applied") {
      expect(parsedSame.results[0].idempotentReplay).toBe(true);
      expect(parsedSame.results[0].entity).toBeDefined();
      expect((parsedSame.results[0].entity as { version: number }).version).toBe(1);
    }

    // After version bump, replay must NOT attach stale/wrong-version entity.
    await instance.services.document.updateDocument(owner, largeDocId, {
      title: "Large Doc v2",
    });
    const replayStaleVersion = await instance.services.syncPush.push(owner, largeReq);
    const parsedStale = syncPushResponseSchema.parse(replayStaleVersion);
    expect(parsedStale.results[0]?.status).toBe("applied");
    if (parsedStale.results[0]?.status === "applied") {
      expect(parsedStale.results[0].idempotentReplay).toBe(true);
      expect(parsedStale.results[0].entity).toBeUndefined();
    }

    // After soft-delete and hard-delete, replay still passes strict wire schema with no entity.
    const trashed = await instance.services.document.trashDocument(owner, largeDocId);
    const replayTrashed = await instance.services.syncPush.push(owner, largeReq);
    const parsedTrashed = syncPushResponseSchema.parse(replayTrashed);
    if (parsedTrashed.results[0]?.status === "applied") {
      expect(parsedTrashed.results[0].entity).toBeUndefined();
    }

    await instance.services.document.hardDeleteDocument(
      owner,
      largeDocId,
      trashed.trashGeneration!,
    );
    const replayDeleted = await instance.services.syncPush.push(owner, largeReq);
    const parsedDeleted = syncPushResponseSchema.parse(replayDeleted);
    if (parsedDeleted.results[0]?.status === "applied") {
      expect(parsedDeleted.results[0].entity).toBeUndefined();
    }

    // Small <= 64 KiB entity stores raw JSON verbatim and replays identically.
    const smallDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const smallMutId = "mut_small_upsert";
    const smallBody = "# Small Doc\n\nTiny body content.";
    const smallReq = {
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      clientId,
      mutations: [
        {
          mutationId: smallMutId,
          clientId,
          clientSeq: 2,
          partitionKey: `doc:${smallDocId}`,
          createdAt: "2026-12-21T00:00:01.000Z",
          op: {
            op: "object.upsert" as const,
            entityType: "document" as const,
            entityId: smallDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article" as const,
              title: "Small Doc",
              contentMarkdown: smallBody,
              tags: [],
              pinned: false,
            },
          },
        },
      ],
    };
    const smallFirst = await instance.services.syncPush.push(owner, smallReq);
    expect(smallFirst.results[0]?.status).toBe("applied");
    const storedSmall = await instance.kernel.syncAudit.getAppliedMutation(
      owner.workspaceId,
      scopedKey,
      smallMutId,
    );
    expect(storedSmall).not.toBeNull();
    expect(storedSmall!.resultJson).not.toContain("__storedFormat");
    expect(sha256Hex(JSON.stringify(smallFirst.results[0]))).toBe(
      sha256Hex(storedSmall!.resultJson),
    );
  });
});
