import "../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { AttachmentRecord, ObjectBlobRecord } from "@inkade/core";
import {
  asAttachmentId,
  asDocumentId,
  asObjectId,
  asSpaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
} from "@inkade/core";
import { createInkadeClient, inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SingleTabLeaderElector,
  SyncEngine,
} from "@inkade/sync-engine";
import { QueryClient } from "@tanstack/react-query";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../test-utils/factories.ts";
import { bindQuickCaptureAttachments, formatUninsertedAttachmentLinks } from "./quick-capture/quick-capture-types.ts";
import { attachCaptureAdeBinding } from "./useQuickCaptureMutations.ts";

describe("attachCaptureAdeBinding", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  function makeClient(result: "resolve" | "reject"): {
    readonly client: InkadeClient;
    readonly calls: Array<Record<string, unknown>>;
  } {
    const calls: Array<Record<string, unknown>> = [];
    const client = createTestInkadeClient();
    Object.defineProperty(client.threadBindings, "upsert", {
      configurable: true,
      value: (input: Record<string, unknown>) => {
        calls.push(input);
        return result === "resolve"
          ? Promise.resolve({ id: "thb_capture_1" })
          : Promise.reject(new Error("thread-bindings unavailable"));
      },
    });
    return { client, calls };
  }

  test("a failed binding is reported as soft failure and never throws", async () => {
    const { client, calls } = makeClient("reject");
    const queryClient = new QueryClient();

    const bound = await attachCaptureAdeBinding({
      client,
      queryClient,
      input: {
        docId: asDocumentId("doc_capture_1"),
        nodeId: null,
        title: "Captured note",
        excerpt: "Body excerpt",
      },
    });

    expect(bound).toBe(false);
    expect(calls).toHaveLength(1);
  });

  test("a successful binding queues the document for ADE pickup", async () => {
    const { client, calls } = makeClient("resolve");
    const queryClient = new QueryClient();

    const bound = await attachCaptureAdeBinding({
      client,
      queryClient,
      input: {
        docId: asDocumentId("doc_capture_2"),
        nodeId: null,
        title: "Captured note",
        excerpt: "Body excerpt",
      },
    });

    expect(bound).toBe(true);
    expect(calls[0]).toMatchObject({
      target: { entityType: "document", entityId: "doc_capture_2" },
      adeKind: "any",
      status: "queued",
      title: "Captured note",
      unreadResult: false,
    });
  });

  test("formats uninserted attachment markdown links and binds all ready attachments safely", async () => {
    const links = formatUninsertedAttachmentLinks([
      {
        localId: "1",
        attachmentId: asAttachmentId("att_1"),
        filename: "pic.png",
        mimeType: "image/png",
        byteSize: 100,
        downloadUrl: "/api/v1/attachments/att_1/download",
        insertedInline: true,
      },
      {
        localId: "2",
        attachmentId: asAttachmentId("att_2"),
        filename: "spec.pdf",
        mimeType: "application/pdf",
        byteSize: 512,
        downloadUrl: "/api/v1/attachments/att_2/download",
        insertedInline: false,
      },
    ]);
    expect(links).toBe("[spec.pdf](/api/v1/attachments/att_2/download)");

    const bound: string[] = [];
    const client = createTestInkadeClient();
    client.entityAttachments.bind = (attId, input) => {
      bound.push(`${attId}->${input.entityType}:${input.entityId}`);
      if (attId === asAttachmentId("att_2")) return Promise.reject(new Error("fail"));
      return Promise.resolve({} as Awaited<ReturnType<typeof client.entityAttachments.bind>>);
    };
    const failures = await bindQuickCaptureAttachments(
      client,
      { entityType: "document", entityId: asDocumentId("doc_1") },
      [
        {
          localId: "1",
          attachmentId: asAttachmentId("att_1"),
          filename: "pic.png",
          mimeType: "image/png",
          byteSize: 100,
          downloadUrl: "/api/v1/attachments/att_1/download",
          insertedInline: false,
        },
        {
          localId: "2",
          attachmentId: asAttachmentId("att_2"),
          filename: "spec.pdf",
          mimeType: "application/pdf",
          byteSize: 512,
          downloadUrl: "/api/v1/attachments/att_2/download",
          insertedInline: false,
        },
      ],
    );
    expect(bound).toEqual(["att_1->document:doc_1", "att_2->document:doc_1"]);
    expect(failures.failures).toHaveLength(1);
  });

  test("bindQuickCaptureAttachments in SyncEngine mode populates both attachments and entityAttachments caches and invalidates attachmentsPrefix", async () => {
    const docId = asDocumentId("doc_att_sync");
    const spcId = asSpaceId("spc_att_sync");
    const attId = asAttachmentId("att_sync_txt");
    const replicaStore = new MemoryReplicaStore("qc_att_sync");
    const outboxStore = new MemoryOutboxStore("qc_att_sync");
    const syncClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4321",
      fetch: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
              workspaceSchemaVersion: 1,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              serverInstanceId: "srv_1",
              syncEpoch: "ep_1",
              workspaceId: "ws_1",
              actorKey: "user:1",
              scopeHash: "h",
              currentSeq: 1,
              serverCurrentSeq: 1,
              cursor: "1",
              latestSeq: 1,
              hasMore: false,
              bootstrapComplete: true,
              entries: [],
              results: [],
              buckets: [],
              stale: false,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
    });
    const engine = new SyncEngine({
      namespace: "qc_att_sync",
      replicaStore,
      outboxStore,
      transport: createSdkSyncTransport(syncClient),
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: true,
      localDebounceMs: 60_000,
    });
    const qc = new QueryClient();
    const invalidated: string[] = [];
    const origInv = qc.invalidateQueries.bind(qc);
    qc.invalidateQueries = (filters, opts) => {
      invalidated.push(JSON.stringify(filters?.queryKey));
      return origInv(filters, opts);
    };

    const failures = await bindQuickCaptureAttachments(
      createTestInkadeClient(),
      { entityType: "document", entityId: docId },
      [
        {
          localId: "l1",
          attachmentId: attId,
          filename: "capture.txt",
          mimeType: "text/plain",
          byteSize: 12,
          downloadUrl: `/api/v1/attachments/${attId}/download`,
          insertedInline: false,
        },
      ],
      { syncEngine: engine, replicaStore, queryClient: qc, spaceId: spcId },
    );

    expect(failures.failures).toHaveLength(0);
    const cachedAtts = qc.getQueryData<readonly AttachmentRecord[]>(
      inkadeQueryKeys.attachments({ entityType: "document", entityId: docId }),
    );
    expect(cachedAtts?.map((a) => a.filename)).toEqual(["capture.txt"]);
    expect(await replicaStore.getEntity("attachment_meta", attId)).not.toBeNull();
    const outboxMuts = await outboxStore.listMutations();
    const bindMut = outboxMuts.find(
      (m) => m.op.op === "relation.mutate" && m.op.relation === "object_blob",
    );
    expect(bindMut?.op).toMatchObject({
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      blobId: attId,
      targetType: "document",
      targetId: docId,
    });
    const storedBlobs = await replicaStore.listEntities<ObjectBlobRecord>("object_blob");
    expect(storedBlobs.some((entry) => entry.data.blobId === attId && entry.data.objectId === asObjectId(docId))).toBe(true);
    await engine.syncNow();
    await Promise.resolve();
    expect(invalidated).toContain(JSON.stringify(inkadeQueryKeys.attachmentsPrefix()));
  });
});
