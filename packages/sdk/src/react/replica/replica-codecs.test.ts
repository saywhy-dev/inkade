import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import {
  asSpaceId,
  asTaskId,
  attachmentExtractionStatusSchema,
  contentTrustTierSchema,
  documentVisibilitySchema,
} from "@inkade/core";
import { MemoryReplicaStore } from "@inkade/sync-engine";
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

  test("accepts valid shapes and rejects missing required fields for all 16 replica entity types", () => {
    resetCorruptReplicaDiagnosticsForTests();
    const samples: ReadonlyArray<readonly [StoredReplicaEntityType, Record<string, unknown>]> = [
      ["document", { id: "doc_1", spaceId: "spc_1", kind: "article", title: "T" }],
      ["outline_node", { id: "nod_1", documentId: "doc_1", orderKey: "a0" }],
      ["task", { id: "tsk_1", spaceId: "spc_1", statusId: "wst_1", title: "Task" }],
      ["project", { id: "prj_1", spaceId: "spc_1", name: "Proj", keyPrefix: "P" }],
      ["project_milestone", { id: "mls_1", projectId: "prj_1", name: "M1" }],
      ["workflow_state", { id: "wst_1", name: "Open", category: "unstarted" }],
      ["entity_comment", { id: "cmt_1", targetType: "document", targetId: "doc_1", anchorKind: "doc" }],
      ["entity_link", { id: "lnk_1", srcType: "document", srcId: "doc_1", dstType: "task" }],
      ["object_blob", { id: "eat_1", blobId: "att_1", objectType: "document", objectId: "doc_1" }],
      ["attachment_meta", { id: "att_1", filename: "a.png", mimeType: "image/png" }],
      ["entity_tag", { id: "etg_1", entityType: "document", entityId: "doc_1", tagKey: "t" }],
      ["entity_property_schema", { id: "eps_1", entityType: "document", scopeType: "space", fields: [] }],
      ["space", { id: "spc_1", name: "Inbox" }],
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

  test("normalizes legacy v3 nullable fields using valid core domain constants", () => {
    resetCorruptReplicaDiagnosticsForTests();
    const doc = parseStoredEntity(
      "document",
      {
        id: "doc_legacy_1",
        spaceId: "spc_1",
        kind: "article",
        title: "Legacy",
        triage: { archived: false, snoozedUntil: null, markedUnread: true },
      },
      () => {},
    );
    expect(doc).not.toBeNull();
    expect(doc?.visibility).toBe("user");
    expect(documentVisibilitySchema.safeParse(doc?.visibility).success).toBe(true);
    expect(doc?.trustTier).toBe("owner_authored");
    expect(contentTrustTierSchema.safeParse(doc?.trustTier).success).toBe(true);
    expect(doc?.triage?.noteMarkdown).toBeNull();
    expect(doc?.icon).toBeNull();
    expect(doc?.docStatus).toBeNull();
    expect(doc?.sourceUrl).toBeNull();
    expect(doc?.sourceMeta).toBeNull();
    expect(doc?.properties).toBeNull();
    expect(doc?.trashGeneration).toBeNull();
    expect(doc?.ownerAttestedAt).toBeNull();
    expect(doc?.ownerAttestedBy).toBeNull();
    expect(doc?.ownerAttestedHash).toBeNull();

    const node = parseStoredEntity(
      "outline_node",
      { id: "nod_legacy_1", documentId: "doc_1", orderKey: "a0" },
      () => {},
    );
    expect(node?.noteMarkdown).toBe("");
    expect(node?.noteText).toBe("");
    expect(node?.mirrorOfNodeId).toBeNull();
    expect(node?.mirrorCount).toBeNull();
    expect(node?.rolledOverToDocId).toBeNull();
    expect(node?.embeddedEntity).toBeNull();

    const attachment = parseStoredEntity(
      "attachment_meta",
      { id: "att_legacy_1", filename: "a.png", mimeType: "image/png" },
      () => {},
    );
    expect(attachment?.extractionStatus).toBe("none");
    expect(attachmentExtractionStatusSchema.safeParse(attachment?.extractionStatus).success).toBe(true);
    expect(attachment?.extractedText).toBeNull();
    expect(attachment?.uploadedByActorKey).toBeNull();
    expect(attachment?.draftLeaseExpiresAt).toBeNull();
    expect(attachment?.deletedAt).toBeNull();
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
