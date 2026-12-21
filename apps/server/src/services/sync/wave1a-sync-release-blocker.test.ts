import { describe, expect, test } from "bun:test";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentId,
  type SyncMutationOp,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import { resolvePrincipalActorKey } from "../scope-guard.ts";
import { SyncBlobStore } from "./sync-blob-store.ts";
import { isEmptySyncScope } from "./sync-pull-service.ts";
import { SyncPushService } from "./sync-push-service.ts";

registerAutoCleanup();

function chunkBytes(bytes: Uint8Array): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += SYNC_BLOB_CHUNK_MAX_BYTES) {
    chunks.push(bytes.slice(offset, Math.min(bytes.byteLength, offset + SYNC_BLOB_CHUNK_MAX_BYTES)));
  }
  return chunks;
}

async function stageLargeBlob(
  store: SyncBlobStore,
  workspaceId: string,
  principalKey: string,
  text: string,
): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  const chunks = chunkBytes(bytes);
  for (let index = 0; index < chunks.length; index += 1) {
    await store.putChunk(
      { workspaceId, actorKey: principalKey, sha256 },
      index,
      chunks.length,
      chunks[index]!,
    );
  }
  return sha256;
}

function docUpsertOp(entityId: DocumentId, contentBlobSha256: string): SyncMutationOp {
  return {
    op: "object.upsert",
    entityType: "document",
    entityId,
    payload: {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: `Large ${entityId}`,
      contentBlobSha256,
      tags: [],
      pinned: false,
    },
  };
}

describe("Wave 1A sync blob lifecycle, protocol mismatch and empty tagAllowlist", () => {
  test("committed >400KB pushes release consumed assemblies and free per-principal staging quota", async () => {
    const harness = await createTestApp({ prefix: "inkade-sync-release-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const principalKey = resolvePrincipalActorKey(owner);
    const store = new SyncBlobStore(harness.dataDir, { maxBlobsPerPrincipal: 1 });
    const pushService = new SyncPushService({
      kernel: harness.instance.kernel,
      sseHub: harness.instance.sseHub,
      documentService: harness.instance.services.document,
      outlineService: harness.instance.services.outline,
      blobReader: store,
    });

    const firstContent = `# Large 1\n${"a".repeat(420 * 1024)}`;
    const firstSha = await stageLargeBlob(store, owner.workspaceId, principalKey, firstContent);
    const firstDocId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const first = await pushService.push(owner, {
      clientId: "cli_release_1",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_release_1",
          clientId: "cli_release_1",
          clientSeq: 1,
          partitionKey: `doc:${firstDocId}`,
          createdAt: new Date().toISOString(),
          op: docUpsertOp(firstDocId, firstSha),
        },
      ],
    });
    expect(first.results[0]?.status).toBe("applied");
    expect(
      await store.readAssembledUtf8({
        workspaceId: owner.workspaceId,
        actorKey: principalKey,
        sha256: firstSha,
      }),
    ).toBeNull();

    // With maxBlobsPerPrincipal=1, a second staging upload only succeeds if the first was released.
    const secondContent = `# Large 2\n${"b".repeat(420 * 1024)}`;
    const secondSha = await stageLargeBlob(store, owner.workspaceId, principalKey, secondContent);
    const secondDocId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const second = await pushService.push(owner, {
      clientId: "cli_release_2",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_release_2",
          clientId: "cli_release_2",
          clientSeq: 2,
          partitionKey: `doc:${secondDocId}`,
          createdAt: new Date().toISOString(),
          op: docUpsertOp(secondDocId, secondSha),
        },
      ],
    });
    expect(second.results[0]?.status).toBe("applied");
    const stored = await harness.instance.kernel.proseTree.getDocumentById(
      owner.workspaceId,
      secondDocId,
    );
    expect(stored?.contentMarkdown).toBe(secondContent);
  });

  test("an exact replay cannot consume a fresh upload of the same bytes", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-sync-restage-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const { syncBlobStore, syncPush } = instance.services;
    const text = "# New upload after commit";
    const upload = () => stageLargeBlob(syncBlobStore, owner.workspaceId, resolvePrincipalActorKey(owner), text);
    const digest = await upload();
    const clientId = "cli_restage";
    const makeRequest = (seq: number) => {
      const id = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
      return {
        clientId, protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [{
          mutationId: `mut_restage_${seq}`, clientId, clientSeq: seq, partitionKey: `doc:${id}`,
          createdAt: new Date().toISOString(), op: docUpsertOp(id, digest),
        }],
      };
    };
    const actorKey = resolvePrincipalActorKey(owner);
    const key = (sha256: string) => ({ workspaceId: owner.workspaceId, actorKey, sha256 });
    const first = makeRequest(1);
    expect((await syncPush.push(owner, first)).results[0]?.status).toBe("applied");
    expect(await syncBlobStore.readAssembledUtf8(key(digest))).toBeNull();
    expect(await upload()).toBe(digest);
    expect((await syncPush.push(owner, first)).results[0]?.idempotentReplay).toBe(true);
    expect((await syncBlobStore.readAssembledUtf8(key(digest)))?.markdown).toBe(text);
    expect((await syncPush.push(owner, makeRequest(2))).results[0]?.status).toBe("applied");
    expect(await syncBlobStore.readAssembledUtf8(key(digest))).toBeNull();
  });

  test("incompatible protocolVersion returns explicit PROTOCOL_VERSION_MISMATCH on HTTP push and pull", async () => {
    const harness = await createTestApp({ prefix: "inkade-sync-proto-", inMemory: true });
    const pushMutation = {
      mutationId: "mut_proto",
      clientId: "cli_proto",
      clientSeq: 1,
      partitionKey: `doc:${createClientDeterministicId(ID_PREFIXES.document)}`,
      createdAt: new Date().toISOString(),
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: createClientDeterministicId(ID_PREFIXES.task),
        payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Protocol probe" },
      },
    };
    const pushRes = await harness.instance.app.request("http://localhost/api/v1/sync/push", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: "cli_proto", protocolVersion: 2, mutations: [pushMutation] }),
    });
    expect(pushRes.status).toBe(400);
    const pushBody = (await pushRes.json()) as {
      error: { code: string; details: Record<string, unknown> };
    };
    expect(pushBody.error.code).toBe("PROTOCOL_VERSION_MISMATCH");
    expect(pushBody.error.details).toMatchObject({
      protocolVersion: 2,
      supportedMinProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      supportedMaxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    });

    const pullRes = await harness.instance.app.request("http://localhost/api/v1/sync/pull", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId: "cli_proto",
        minProtocolVersion: 2,
        maxProtocolVersion: 2,
        mode: "delta",
        lastSyncSeq: 0,
      }),
    });
    expect(pullRes.status).toBe(400);
    const pullBody = (await pullRes.json()) as {
      error: { code: string; details: Record<string, unknown> };
    };
    expect(pullBody.error.code).toBe("PROTOCOL_VERSION_MISMATCH");
    expect(pullBody.error.details).toMatchObject({
      minProtocolVersion: 2,
      maxProtocolVersion: 2,
      supportedMinProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      supportedMaxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    });
  });

  test("empty tagAllowlist is treated as an empty fail-closed sync scope", () => {
    expect(
      isEmptySyncScope({
        allowedSpaceIds: "*",
        tagAllowlist: [],
        principalKey: "user:owner",
      }),
    ).toBe(true);
    expect(
      isEmptySyncScope({
        allowedSpaceIds: "*",
        tagAllowlist: ["public"],
        principalKey: "user:owner",
      }),
    ).toBe(false);
  });
});
