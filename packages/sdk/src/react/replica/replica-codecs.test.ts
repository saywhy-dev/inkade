import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  attachmentExtractionStatusSchema,
  contentTrustTierSchema,
  documentVisibilitySchema,
} from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
  type OutboxMutationRecord,
} from "@inkade/sync-engine";
import { InkadeApiError } from "../../errors.ts";
import { InkadeHttpTransport } from "../../http-transport.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { createAiResource } from "../../resources/ai.ts";
import { parseAuthEmailSessionResponse } from "../../resources/bootstrap.ts";
import { parseInkadeEventFrame } from "../../sse.ts";
import { syncTaskCachesFromReplica } from "./replica-cache-sync.ts";
import {
  parseStoredEntity,
  resetCorruptReplicaDiagnosticsForTests,
  type CorruptReplicaEntityDiagnostic,
  type StoredReplicaEntityType,
} from "./replica-reader-primitives.ts";

describe("parseStoredEntity table-driven replica codec & deduped diagnostics (Red #4)", () => {
  test("skips corrupt rows and emits deduplicated diagnostics without throwing", () => {
    resetCorruptReplicaDiagnosticsForTests();
    const seen: CorruptReplicaEntityDiagnostic[] = [];
    const onCorrupt = (diag: CorruptReplicaEntityDiagnostic) => seen.push(diag);

    expect(parseStoredEntity("document", { bad: true }, onCorrupt)).toBeNull();
    expect(parseStoredEntity("document", { bad: true }, onCorrupt)).toBeNull();
    expect(seen).toEqual([
      { entityType: "document", entityId: null, reason: "missing_or_invalid_fields" },
    ]);

    expect(parseStoredEntity("task", "not-an-object", onCorrupt)).toBeNull();
    expect(parseStoredEntity("task", "not-an-object", onCorrupt)).toBeNull();
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual({ entityType: "task", entityId: null, reason: "not_object" });

    expect(
      parseStoredEntity(
        "bogus_unknown" as StoredReplicaEntityType,
        { id: "x_1" },
        onCorrupt,
      ),
    ).toBeNull();
    expect(seen[2]).toEqual({
      entityType: "bogus_unknown",
      entityId: "x_1",
      reason: "unknown_entity_type",
    });
  });

  test("accepts valid v4 shapes and rejects missing required or explicit nullable fields for all 16 replica entity types", () => {
    resetCorruptReplicaDiagnosticsForTests();
    const samples: ReadonlyArray<readonly [StoredReplicaEntityType, Record<string, unknown>]> = [
      [
        "document",
        {
          id: "doc_1",
          spaceId: "spc_1",
          kind: "article",
          title: "T",
          visibility: "user",
          trustTier: "owner_authored",
          ownerAttestedAt: null,
          ownerAttestedBy: null,
          ownerAttestedHash: null,
          triage: null,
          icon: null,
          docStatus: null,
          sourceUrl: null,
          sourceMeta: null,
          properties: null,
          trashGeneration: null,
        },
      ],
      [
        "outline_node",
        {
          id: "nod_1",
          documentId: "doc_1",
          orderKey: "a0",
          noteMarkdown: "",
          noteText: "",
          mirrorOfNodeId: null,
          mirrorCount: null,
          rolledOverToDocId: null,
          embeddedEntity: null,
        },
      ],
      ["task", { id: "tsk_1", spaceId: "spc_1", statusId: "wst_1", title: "Task" }],
      ["project", { id: "prj_1", spaceId: "spc_1", name: "Proj", keyPrefix: "P" }],
      ["project_milestone", { id: "mls_1", projectId: "prj_1", name: "M1" }],
      ["workflow_state", { id: "wst_1", name: "Open", category: "unstarted" }],
      ["entity_comment", { id: "cmt_1", targetType: "document", targetId: "doc_1", anchorKind: "doc" }],
      ["entity_link", { id: "lnk_1", srcType: "document", srcId: "doc_1", dstType: "task" }],
      ["object_blob", { id: "eat_1", blobId: "att_1", objectType: "document", objectId: "doc_1" }],
      [
        "attachment_meta",
        {
          id: "att_1",
          filename: "a.png",
          mimeType: "image/png",
          extractionStatus: "none",
          extractedText: null,
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
      ],
      ["entity_tag", { id: "etg_1", entityType: "document", entityId: "doc_1", tagKey: "t" }],
      ["entity_property_schema", { id: "eps_1", entityType: "document", scopeType: "space", fields: [] }],
      ["space", { id: "spc_1", name: "Inbox", icon: null, color: null, defaultKind: null, guidanceDocId: null }],
      ["saved_view", { id: "view_1", name: "Today" }],
      ["document_template", { id: "tpl_1", name: "Daily", kind: "outline" }],
      ["workspace_tag", { tagKey: "t", workspaceId: "ws_1", displayName: "T" }],
    ];
    expect(samples).toHaveLength(16);
    for (const [entityType, valid] of samples) {
      expect<unknown>(parseStoredEntity(entityType, valid, () => {})).toMatchObject(valid);
      expect(parseStoredEntity(entityType, {}, () => {})).toBeNull();
    }
  });

  test("rejects legacy v3 rows missing explicit nullable keys or invalid domain literals and reports diagnostics", () => {
    resetCorruptReplicaDiagnosticsForTests();
    const seen: CorruptReplicaEntityDiagnostic[] = [];
    const onCorrupt = (diag: CorruptReplicaEntityDiagnostic) => seen.push(diag);

    const legacyDoc = {
      id: "doc_legacy_1",
      spaceId: "spc_1",
      kind: "article",
      title: "Legacy",
      triage: { archived: false, snoozedUntil: null, markedUnread: true },
    };
    expect(parseStoredEntity("document", legacyDoc, onCorrupt)).toBeNull();

    const fullDoc = {
      id: "doc_valid_domain",
      spaceId: "spc_1",
      kind: "article",
      title: "Valid",
      visibility: documentVisibilitySchema.options[0],
      trustTier: contentTrustTierSchema.options[0],
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: { archived: false, snoozedUntil: null, markedUnread: true, noteMarkdown: null },
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      trashGeneration: null,
    };
    expect(parseStoredEntity("document", fullDoc, onCorrupt)).not.toBeNull();
    expect(
      parseStoredEntity("document", { ...fullDoc, id: "doc_bad_vis", visibility: "public" }, onCorrupt),
    ).toBeNull();
    expect(
      parseStoredEntity("document", { ...fullDoc, id: "doc_bad_trust", trustTier: "untrusted" }, onCorrupt),
    ).toBeNull();
    expect(
      parseStoredEntity(
        "document",
        {
          ...fullDoc,
          id: "doc_bad_triage",
          triage: { archived: false, snoozedUntil: null, markedUnread: true },
        },
        onCorrupt,
      ),
    ).toBeNull();

    expect(
      parseStoredEntity(
        "outline_node",
        { id: "nod_legacy_1", documentId: "doc_1", orderKey: "a0" },
        onCorrupt,
      ),
    ).toBeNull();

    expect(
      parseStoredEntity("space", { id: "spc_legacy_1", name: "Inbox" }, onCorrupt),
    ).toBeNull();

    expect(
      parseStoredEntity(
        "attachment_meta",
        { id: "att_legacy_1", filename: "a.png", mimeType: "image/png" },
        onCorrupt,
      ),
    ).toBeNull();
    expect(
      parseStoredEntity(
        "attachment_meta",
        {
          id: "att_bad_status",
          filename: "a.png",
          mimeType: "image/png",
          extractionStatus: "bogus",
          extractedText: null,
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        onCorrupt,
      ),
    ).toBeNull();
    expect(
      attachmentExtractionStatusSchema.safeParse(attachmentExtractionStatusSchema.options[0]).success,
    ).toBe(true);

    expect(seen).toEqual([
      { entityType: "document", entityId: "doc_legacy_1", reason: "missing_or_invalid_fields" },
      { entityType: "document", entityId: "doc_bad_vis", reason: "missing_or_invalid_fields" },
      { entityType: "document", entityId: "doc_bad_trust", reason: "missing_or_invalid_fields" },
      { entityType: "document", entityId: "doc_bad_triage", reason: "missing_or_invalid_fields" },
      { entityType: "outline_node", entityId: "nod_legacy_1", reason: "missing_or_invalid_fields" },
      { entityType: "space", entityId: "spc_legacy_1", reason: "missing_or_invalid_fields" },
      { entityType: "attachment_meta", entityId: "att_legacy_1", reason: "missing_or_invalid_fields" },
      { entityType: "attachment_meta", entityId: "att_bad_status", reason: "missing_or_invalid_fields" },
    ]);
  });

  test("SyncEngine baseline replay and conflict duplicate projections pass strict parseStoredEntity with zero diagnostics", async () => {
    resetCorruptReplicaDiagnosticsForTests();
    const seen: CorruptReplicaEntityDiagnostic[] = [];
    const onCorrupt = (diag: CorruptReplicaEntityDiagnostic) => seen.push(diag);
    const nowIso = "2026-12-21T00:00:00.000Z";
    const docId = asDocumentId("doc_replay_strict_1");
    const conflictDocId = asDocumentId("doc_conflict_strict_1");
    const nodeId = asOutlineNodeId("nod_replay_strict_1");
    const spaceId = asSpaceId("spc_replay_strict_1");

    const replica = new MemoryReplicaStore("ns_dup_strict");
    const outbox = new MemoryOutboxStore("ns_dup_strict");
    const unused = () => Promise.reject(new Error("offline"));
    const engine = new SyncEngine({
      namespace: replica.namespace,
      replicaStore: replica,
      outboxStore: outbox,
      initialOnline: false,
      transport: {
        push: unused,
        pull: unused,
        checksums: unused,
        uploadBlobChunk: unused,
        getOversizeEntity: unused,
        uploadAttachment: unused,
      },
    });
    await engine.start();
    try {
      // 1. Seed confirmed baseline doc (triage: null), enqueue m1 (title patch) and m2
      //    (triagePatch omitting noteMarkdown), then discard m1 keeping m2 detached so
      //    reconcileEntityProjectionsFromBaselines replays m2 onto baseline -> strict parseStoredEntity.
      await replica.applyEntriesMonotonic([
        {
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId,
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 1,
          version: 1,
          updatedAt: nowIso,
          data: {
            id: docId,
            spaceId,
            kind: "article",
            title: "Confirmed Base",
            visibility: "user",
            trustTier: "owner_authored",
            ownerAttestedAt: null,
            ownerAttestedBy: null,
            ownerAttestedHash: null,
            triage: null,
            icon: null,
            docStatus: null,
            sourceUrl: null,
            sourceMeta: null,
            properties: null,
            trashGeneration: null,
            contentMarkdown: "Base",
          },
        },
      ]);
      const { record: m1 } = await engine.enqueueMutationWithProjection({
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: docId,
          expectedVersion: 1,
          patch: { title: "M1 Title" },
        },
        projection: {
          puts: [
            {
              key: `document:${docId}`,
              entityType: "document",
              entityId: docId,
              spaceId,
              scopeRootType: "document",
              scopeRootId: docId,
              syncSeq: 0,
              version: 1,
              updatedAt: nowIso,
              data: {
                id: docId,
                spaceId,
                kind: "article",
                title: "M1 Title",
                visibility: "user",
                trustTier: "owner_authored",
                ownerAttestedAt: null,
                ownerAttestedBy: null,
                ownerAttestedHash: null,
                triage: null,
                icon: null,
                docStatus: null,
                sourceUrl: null,
                sourceMeta: null,
                properties: null,
                trashGeneration: null,
                contentMarkdown: "Base",
              },
            },
          ],
        },
      });
      await outbox.updateMutation(m1.mutationId, (r) => ({ ...r, status: "blocked_by_dependency" }));
      await engine.enqueueMutationWithProjection({
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: docId,
          expectedVersion: 1,
          patch: { triagePatch: { archived: true } },
        },
      });
      const preview = await engine.previewDiscardBlockedMutation(m1.mutationId);
      await engine.discardBlockedMutation(m1.mutationId, {
        dependentAction: "keep_detached",
        expectedAffectedIds: preview.affectedMutationIds,
      });
      const replayedDoc = await replica.getEntity("document", docId);
      expect(replayedDoc).not.toBeNull();
      const parsedReplayedDoc = parseStoredEntity("document", replayedDoc?.data, onCorrupt);
      expect(parsedReplayedDoc).not.toBeNull();
      expect(parsedReplayedDoc?.triage?.archived).toBe(true);
      expect(parsedReplayedDoc?.triage?.noteMarkdown).toBeNull();

      // 2. Seed a conflicted prose.patch and resolveConflictDuplicateAsNew -> projectConflictDuplicateRecord
      const conflictRecord: OutboxMutationRecord = {
        mutationId: "mut_conflict_strict_1",
        clientId: "cli_dup_strict",
        clientSeq: 99,
        partitionKey: `doc:${conflictDocId}`,
        groupId: null,
        dependsOn: [],
        op: {
          op: "prose.patch",
          documentId: conflictDocId,
          baseVersion: 1,
          baseContentSha256: "a".repeat(64),
          contentMarkdown: "Preserved conflict draft",
          referencedAttachmentIds: [],
        },
        status: "conflict",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: "VERSION_CONFLICT",
        lastErrorMessage: "conflict",
        conflictDetail: {
          entityId: conflictDocId,
          serverVersion: 2,
          serverContentMarkdown: "Server body",
          localContentMarkdown: "Preserved conflict draft",
          baseVersion: 1,
          reason: "VERSION_CONFLICT",
          detectedAt: nowIso,
        },
      };
      await outbox.enqueue(conflictRecord);
      const dupRecord = await engine.resolveConflictDuplicateAsNew(conflictRecord.mutationId, {
        spaceId,
        kind: "article",
        title: "Conflict Copy",
      });
      expect(dupRecord.op.op).toBe("object.upsert");
      if (dupRecord.op.op !== "object.upsert") {
        throw new Error("Expected object.upsert duplicate mutation");
      }
      const storedDup = await replica.getEntity("document", dupRecord.op.entityId);
      expect(storedDup).not.toBeNull();
      expect(parseStoredEntity("document", storedDup?.data, onCorrupt)).not.toBeNull();

      // 3. Replaying an outline_node create via outline.batch produces a strict v4 outline_node.
      const { record: n1 } = await engine.enqueueMutationWithProjection({
        op: {
          op: "outline.batch",
          entityId: docId,
          operations: [{ op: "create", id: nodeId, parentNodeId: null, contentMarkdown: "First" }],
        },
        projection: {
          puts: [
            {
              key: `outline_node:${nodeId}`,
              entityType: "outline_node",
              entityId: nodeId,
              spaceId,
              scopeRootType: "document",
              scopeRootId: docId,
              syncSeq: 0,
              version: null,
              updatedAt: nowIso,
              data: {
                id: nodeId,
                documentId: docId,
                orderKey: "a0",
                noteMarkdown: "",
                noteText: "",
                mirrorOfNodeId: null,
                mirrorCount: null,
                rolledOverToDocId: null,
                embeddedEntity: null,
              },
            },
          ],
        },
      });
      expect(n1.op.op).toBe("outline.batch");
      const storedNode = await replica.getEntity("outline_node", nodeId);
      expect(parseStoredEntity("outline_node", storedNode?.data, onCorrupt)).not.toBeNull();
      expect(seen).toEqual([]);
    } finally {
      await engine.stop();
    }
  });

  test("syncTaskCachesFromReplica does not warn when React Query cache holds null", async () => {
    resetCorruptReplicaDiagnosticsForTests();
    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args);
    try {
      const qc = new QueryClient();
      const replica = new MemoryReplicaStore("ns_null_cache_test");
      const taskId = asTaskId("tsk_null_cache_test");
      qc.setQueryData(inkadeQueryKeys.task(taskId), null);
      await replica.applyEntriesMonotonic([
        {
          key: `task:${taskId}`,
          entityType: "task",
          entityId: taskId,
          spaceId: asSpaceId("spc_1"),
          scopeRootType: "task",
          scopeRootId: taskId,
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-12-01T00:00:00.000Z",
          data: {
            id: taskId,
            workspaceId: "ws_1",
            spaceId: "spc_1",
            statusId: "wst_1",
            title: "Task",
            orderKey: "a0",
            version: 1,
            trashedAt: null,
            completedAt: null,
            canceledAt: null,
            scheduledDate: null,
            dueDate: null,
          },
        },
      ]);
      await syncTaskCachesFromReplica(qc, replica, { skipUnsettled: true });
      expect(warnings.filter((w) => String(w[0]).includes("corrupt rebuildable"))).toEqual([]);
    } finally {
      console.warn = origWarn;
    }
  });
});

describe("SDK boundary JSON codecs (sse, bootstrap, ai)", () => {
  test("parseInkadeEventFrame rejects malformed frames and accepts valid event envelopes", () => {
    expect(() => parseInkadeEventFrame("[]")).toThrow(/object/i);
    expect(() => parseInkadeEventFrame(JSON.stringify({ type: "sync.poke", payload: {} }))).toThrow(/seq/i);
    expect(() => parseInkadeEventFrame(JSON.stringify({ seq: 1, payload: {} }))).toThrow(/type/i);
    expect(() => parseInkadeEventFrame(JSON.stringify({ seq: 1, type: "sync.poke", payload: null }))).toThrow(/payload/i);
    const ok = parseInkadeEventFrame(
      JSON.stringify({ seq: 7, type: "sync.poke", payload: { syncSeq: 7, syncEpoch: "ep_1" } }),
    );
    expect(ok.seq).toBe(7);
    expect(ok.type).toBe("sync.poke");

    const gap = parseInkadeEventFrame(
      JSON.stringify({ type: "sync.gap", workspaceId: "ws_default", fromSeq: 4, currentSeq: 9 }),
    ) as unknown as Record<string, unknown>;
    expect(gap.type).toBe("sync.gap");
    expect(gap.fromSeq).toBe(4);
    expect(() => parseInkadeEventFrame(JSON.stringify({ type: "sync.gap" }))).toThrow(/fromSeq/i);
    expect(() =>
      parseInkadeEventFrame(JSON.stringify({ type: "sync.gap", fromSeq: 1, currentSeq: "bad" })),
    ).toThrow(/currentSeq/i);
    expect(() =>
      parseInkadeEventFrame(JSON.stringify({ type: "sync.gap", fromSeq: 1, workspaceId: 42 })),
    ).toThrow(/workspaceId/i);
  });

  test("parseAuthEmailSessionResponse validates empty, valid, and malformed Better Auth payloads", () => {
    expect(parseAuthEmailSessionResponse("   ")).toEqual({});
    expect(
      parseAuthEmailSessionResponse(
        JSON.stringify({
          token: "tok_1",
          user: { id: "usr_1", email: "a@b.test", name: "A" },
        }),
      ),
    ).toEqual({
      token: "tok_1",
      user: { id: "usr_1", email: "a@b.test", name: "A" },
    });
    expect(() => parseAuthEmailSessionResponse("{bad")).toThrow(InkadeApiError);
    expect(() => parseAuthEmailSessionResponse("[]")).toThrow(InkadeApiError);
    expect(() => parseAuthEmailSessionResponse(JSON.stringify({ token: 123 }))).toThrow(InkadeApiError);
    expect(() => parseAuthEmailSessionResponse(JSON.stringify({ user: { id: "u" } }))).toThrow(InkadeApiError);
  });

  test("ai rewriteStream skips malformed or untyped SSE JSON chunks cleanly", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("data: {bad-json\n\n"));
        controller.enqueue(encoder.encode('data: {"noType":true}\n\n'));
        controller.enqueue(encoder.encode('data: {"type":"delta","text":"ok"}\n\n'));
        controller.enqueue(encoder.encode('data: {"type":"done","fullText":"ok!"}\n\n'));
        controller.close();
      },
    });
    const ai = createAiResource(
      new InkadeHttpTransport({
        baseUrl: "http://127.0.0.1:4311",
        fetch: () => Promise.resolve(new Response(stream, { status: 200 })),
      }),
    );
    const deltas: string[] = [];
    const out = await ai.rewriteStream(
      { action: "polish", selectedText: "hi" },
      { onDelta: (chunk) => deltas.push(chunk) },
    );
    expect(deltas).toEqual(["ok"]);
    expect(out).toBe("ok!");
  });
});
