import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  asAttachmentId,
  asOutlineNodeId,
  asSpaceId,
  asSteeringNoteId,
  asUserId,
  asWorkspaceId,
  summarizeThreadTokenScope,
  type AttachmentId,
  type AttachmentRecord,
  type ThreadTokenScopeSummary,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { adeThreadBindings, outlineNodes, spaces, workspaces } from "../../schema/sqlite.ts";
import { createInkadeDbKernel } from "./index.ts";
import { seedBuiltInObjectTypesSync } from "./helpers/object-types-seed.ts";
import { mapThreadBindingRow } from "./mappers/automation.ts";
import { mapAttachmentRow, mapDocumentAssetRow, mapDocumentAssetSyncRow } from "./mappers/assets.ts";
import { mapDocumentSummaryRow, mapDocumentSyncRow, mapOutlineNodeRow } from "./mappers/documents.ts";
import { mapWakeEventRow } from "./mappers/wake.ts";
import { mapSpaceRow } from "./mappers/workspace.ts";
import { documents, documentTriage, threadWakeEvents } from "../../schema/sqlite.ts";
import {
  hydrateAttachmentEntities,
  hydrateDocumentEntities,
  hydrateOutlineNodeEntities,
} from "./sync-hydrate-documents.ts";

const WS = asWorkspaceId("ws_mapper_regressions");
const SPACE = asSpaceId("spc_mapper_regressions");
const TS = "2026-12-10T00:00:00.000Z";
const FUTURE = "2030-01-01T00:00:00.000Z";

function setup() {
  const bundle = createSqliteDatabase(":memory:");
  bundle.db
    .insert(workspaces)
    .values({ id: WS, slug: "mapper-regressions", name: "Mapper Regressions", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS })
    .run();
  seedBuiltInObjectTypesSync(bundle.db, WS, TS);
  bundle.db
    .insert(spaces)
    .values({ id: SPACE, workspaceId: WS, slug: "mapper", name: "Mapper", createdAt: TS, updatedAt: TS })
    .run();
  const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
  return { sqlite: bundle.sqlite, kernel, close: () => bundle.sqlite.close() };
}

let attachmentSeq = 0;
function nextAttachmentId(): AttachmentId {
  attachmentSeq += 1;
  return asAttachmentId(`att_mapper_${attachmentSeq.toString().padStart(4, "0")}`);
}

async function upload(
  ctx: ReturnType<typeof setup>,
  options?: {
    readonly id?: AttachmentId | undefined;
    readonly draftLeaseExpiresAt?: string | null | undefined;
    readonly sha256?: string | undefined;
  },
): Promise<AttachmentRecord> {
  const id = options?.id ?? nextAttachmentId();
  return ctx.kernel.blob.createAttachment(WS, {
    id,
    mimeType: "text/plain",
    byteSize: 12,
    sha256: options?.sha256 ?? `sha_${id}`,
    storageKey: `blobs/${id}.txt`,
    filename: `${id}.txt`,
    draftLeaseExpiresAt: options?.draftLeaseExpiresAt ?? null,
  });
}

function syncScope() {
  return {
    principalKey: "user:owner",
    allowedSpaceIds: "*" as const,
  };
}

describe("tightened DB mapper contracts", () => {
  test("listAttachmentsByEntity and sync-hydrate-documents preserve ready/failed derivative projections", async () => {
    const ctx = setup();
    try {
      const doc = await ctx.kernel.proseTree.createDocument(WS, {
        spaceId: SPACE,
        kind: "article",
        title: "Attachment host",
        contentMarkdown: "body",
      });
      const ready = await upload(ctx);
      const failed = await upload(ctx);
      const updatedReady = await ctx.kernel.blob.updateAttachmentExtraction(WS, ready.id, "Ready extracted text", "ready");
      expect(updatedReady?.extractionStatus).toBe("ready");
      await ctx.kernel.blob.updateAttachmentExtraction(WS, failed.id, null, "failed");

      await ctx.kernel.blob.bindEntityAttachment(WS, {
        spaceId: SPACE,
        entityType: "document",
        entityId: doc.id,
        attachmentId: ready.id,
        role: "inline",
      });
      await ctx.kernel.blob.bindEntityAttachment(WS, {
        spaceId: SPACE,
        entityType: "document",
        entityId: doc.id,
        attachmentId: failed.id,
        role: "inline",
      });

      const listed = await ctx.kernel.blob.listAttachmentsByEntity(WS, {
        entityType: "document",
        entityId: doc.id,
      });
      const listedReady = listed.find((item) => item.id === ready.id) as
        | (AttachmentRecord & { readonly extractionError?: string | null })
        | undefined;
      const listedFailed = listed.find((item) => item.id === failed.id) as
        | (AttachmentRecord & { readonly extractionError?: string | null })
        | undefined;
      expect(listedReady?.extractionStatus).toBe("ready");
      expect(listedReady?.extractedText).toBe("Ready extracted text");
      expect(listedReady?.extractionError).toBeNull();
      expect(listedFailed?.extractionStatus).toBe("failed");
      expect(listedFailed?.extractedText).toBeNull();
      expect(listedFailed?.extractionError).toBe("EXTRACTION_FAILED");

      const hydrated = hydrateAttachmentEntities(
        {
          ctx: { sqlite: ctx.sqlite, db: ctx.kernel.db, tx: ctx.kernel.tx },
          workspaceId: WS,
          scope: syncScope(),
        },
        new Map([
          [ready.id, 1],
          [failed.id, 2],
        ]),
      );
      const hydratedReady = hydrated.find((item) => item.entityId === ready.id)?.data as
        | (AttachmentRecord & { readonly extractionError?: string | null })
        | undefined;
      const hydratedFailed = hydrated.find((item) => item.entityId === failed.id)?.data as
        | (AttachmentRecord & { readonly extractionError?: string | null })
        | undefined;
      expect(hydratedReady?.extractionStatus).toBe("ready");
      expect(hydratedReady?.extractedText).toBe("Ready extracted text");
      expect(hydratedReady?.extractionError).toBeNull();
      expect(hydratedFailed?.extractionStatus).toBe("failed");
      expect(hydratedFailed?.extractedText).toBeNull();
      expect(hydratedFailed?.extractionError).toBe("EXTRACTION_FAILED");
    } finally {
      ctx.close();
    }
  });

  test("attachment revive, renew, and reclaim preserve existing derivatives and map absent ones to none", async () => {
    const ctx = setup();
    try {
      const revivedWithDerivative = await upload(ctx);
      await ctx.kernel.blob.updateAttachmentExtraction(WS, revivedWithDerivative.id, "Revived extraction", "ready");
      await ctx.kernel.blob.deleteAttachment(WS, revivedWithDerivative.id);
      const revived = await ctx.kernel.blob.createAttachment(WS, {
        id: revivedWithDerivative.id,
        mimeType: "text/plain",
        byteSize: 24,
        sha256: "sha_revived_new",
        storageKey: `blobs/${revivedWithDerivative.id}.txt`,
        filename: "revived.txt",
      });
      expect(revived.extractionStatus).toBe("ready");
      expect(revived.extractedText).toBe("Revived extraction");

      const revivedWithoutDerivative = await upload(ctx);
      await ctx.kernel.blob.deleteAttachment(WS, revivedWithoutDerivative.id);
      const revivedNone = await ctx.kernel.blob.createAttachment(WS, {
        id: revivedWithoutDerivative.id,
        mimeType: "text/plain",
        byteSize: 24,
        sha256: "sha_revived_none",
        storageKey: `blobs/${revivedWithoutDerivative.id}.txt`,
        filename: "revived-none.txt",
      });
      expect(revivedNone.extractionStatus).toBe("none");
      expect(revivedNone.extractedText).toBeNull();

      const renewedWithDerivative = await upload(ctx, { draftLeaseExpiresAt: FUTURE });
      await ctx.kernel.blob.updateAttachmentExtraction(WS, renewedWithDerivative.id, "Renewed extraction", "ready");
      const renewed = await ctx.kernel.blob.renewDraftLease(WS, renewedWithDerivative.id, "2031-01-01T00:00:00.000Z");
      expect(renewed?.extractionStatus).toBe("ready");
      expect(renewed?.extractedText).toBe("Renewed extraction");

      const renewedWithoutDerivative = await upload(ctx, { draftLeaseExpiresAt: FUTURE });
      const renewedNone = await ctx.kernel.blob.renewDraftLease(WS, renewedWithoutDerivative.id, "2031-01-01T00:00:00.000Z");
      expect(renewedNone?.extractionStatus).toBe("none");
      expect(renewedNone?.extractedText).toBeNull();

      const reclaimedWithDerivative = await upload(ctx);
      await ctx.kernel.blob.updateAttachmentExtraction(WS, reclaimedWithDerivative.id, "Reclaimed extraction", "ready");
      const reclaimed = await ctx.kernel.blob.reclaimOrphanCandidates(WS, TS, [reclaimedWithDerivative.id]);
      expect(reclaimed.reclaimed[0]?.extractionStatus).toBe("ready");
      expect(reclaimed.reclaimed[0]?.extractedText).toBe("Reclaimed extraction");

      const reclaimedWithoutDerivative = await upload(ctx);
      const reclaimedNone = await ctx.kernel.blob.reclaimOrphanCandidates(WS, TS, [reclaimedWithoutDerivative.id]);
      expect(reclaimedNone.reclaimed[0]?.extractionStatus).toBe("none");
      expect(reclaimedNone.reclaimed[0]?.extractedText).toBeNull();
    } finally {
      ctx.close();
    }
  });

  test("unified mapOutlineNodeRow covers collapsed/authorType/embeddedEntity and matches Sync and Store output", async () => {
    const ctx = setup();
    try {
      const doc = await ctx.kernel.proseTree.createDocument(WS, {
        spaceId: SPACE,
        kind: "outline",
        title: "Outline mapping host",
        contentMarkdown: "",
      });
      const embeddedNode = await ctx.kernel.proseTree.createOutlineNode(WS, {
        documentId: doc.id,
        parentNodeId: null,
        contentMarkdown: "Embedded node",
        collapsed: true,
        authorType: "agent",
        embeddedEntity: { entityType: "document", entityId: doc.id },
      });
      const plainNode = await ctx.kernel.proseTree.createOutlineNode(WS, {
        documentId: doc.id,
        parentNodeId: null,
        contentMarkdown: "Plain node",
        collapsed: false,
        authorType: "human",
      });

      expect(embeddedNode.collapsed).toBe(true);
      expect(embeddedNode.authorType).toBe("agent");
      expect(embeddedNode.embeddedEntity).toEqual({ entityType: "document", entityId: doc.id });
      expect(plainNode.collapsed).toBe(false);
      expect(plainNode.authorType).toBe("human");
      expect(plainNode.embeddedEntity).toBeNull();

      const rawRows = ctx.kernel.db
        .select()
        .from(outlineNodes)
        .where(eq(outlineNodes.documentId, doc.id))
        .all();
      const rawEmbedded = rawRows.find((row) => row.id === embeddedNode.id);
      const rawPlain = rawRows.find((row) => row.id === plainNode.id);
      expect(rawEmbedded).toBeDefined();
      expect(rawPlain).toBeDefined();
      expect(mapOutlineNodeRow(rawEmbedded!)).toEqual(embeddedNode);
      expect(mapOutlineNodeRow(rawPlain!)).toEqual(plainNode);

      const storeNodes = await ctx.kernel.proseTree.listOutlineNodes(doc.id);
      const hydrated = hydrateOutlineNodeEntities(
        {
          ctx: { sqlite: ctx.sqlite, db: ctx.kernel.db, tx: ctx.kernel.tx },
          workspaceId: WS,
          scope: syncScope(),
        },
        new Map([
          [embeddedNode.id, 1],
          [plainNode.id, 2],
        ]),
      );
      for (const nodeId of [embeddedNode.id, plainNode.id]) {
        const storeNode = storeNodes.find((node) => node.id === nodeId);
        const syncNode = hydrated.find((item) => item.entityId === nodeId)?.data;
        expect(storeNode).toBeDefined();
        expect(syncNode).toEqual(storeNode);
      }
    } finally {
      ctx.close();
    }
  });

  test("mapThreadBindingRow accepts explicit null / empty scope summaries equivalently and maps provided summaries", async () => {
    const ctx = setup();
    try {
      const doc = await ctx.kernel.proseTree.createDocument(WS, {
        spaceId: SPACE,
        kind: "article",
        title: "Binding host",
        contentMarkdown: "body",
      });
      const insertRow: typeof adeThreadBindings.$inferInsert = {
        id: "bnd_mapper_base",
        workspaceId: WS,
        spaceId: SPACE,
        targetType: "document",
        targetId: doc.id,
        anchorJson: null,
        adeKind: "codex",
        externalWorkspaceId: null,
        externalThreadId: "thr_mapper_base",
        deepLink: null,
        title: "Mapper binding",
        status: "running",
        lastSummary: null,
        unreadResult: false,
        lastSyncedAt: TS,
        createdAt: TS,
        createdByTokenId: null,
        runningSince: null,
        parentBindingId: null,
        progressStepsJson: null,
        activitiesJson: "[]",
        pendingApprovalJson: null,
        steeringQueueJson: null,
        lastAckAt: null,
        cancelRequestedAt: null,
        leaseExpiresAt: null,
        releasedAt: null,
      };
      ctx.kernel.db.insert(adeThreadBindings).values(insertRow).run();
      const row = ctx.kernel.db
        .select()
        .from(adeThreadBindings)
        .where(eq(adeThreadBindings.id, "bnd_mapper_base"))
        .get();
      expect(row).toBeDefined();

      expect(mapThreadBindingRow(row!, null)).toEqual(mapThreadBindingRow(row!, new Map()));
      expect(mapThreadBindingRow(row!, null).tokenScopeSummary).toBeNull();

      // Legacy SQLite JSON containing `"mode":"interrupt"` must be preserved and normalized to `"queued"` (never `[]`).
      const legacySteeringRow = {
        ...row!,
        steeringQueueJson: JSON.stringify([
          {
            id: "stn_legacy_1",
            text: "Keep me after interrupt deprecation",
            mode: "interrupt",
            createdAt: TS,
            deliveredAt: null,
          },
          {
            id: "stn_queued_2",
            text: "Already queued",
            mode: "queued",
            createdAt: TS,
            deliveredAt: TS,
          },
        ]),
      };
      expect(mapThreadBindingRow(legacySteeringRow, null).steeringQueue).toEqual([
        {
          id: asSteeringNoteId("stn_legacy_1"),
          text: "Keep me after interrupt deprecation",
          mode: "queued",
          createdAt: TS,
          deliveredAt: null,
        },
        {
          id: asSteeringNoteId("stn_queued_2"),
          text: "Already queued",
          mode: "queued",
          createdAt: TS,
          deliveredAt: TS,
        },
      ]);

      // A token-bearing row resolves its summary only when a summary map supplies it.
      const tokenRow = { ...row!, createdByTokenId: "tok_mapper_scope" };
      expect(mapThreadBindingRow(tokenRow, null).tokenScopeSummary).toBeNull();
      expect(mapThreadBindingRow(tokenRow, new Map()).tokenScopeSummary).toBeNull();
      const summary: ThreadTokenScopeSummary = summarizeThreadTokenScope({
        permission: "read",
        spaceIds: [],
        includeDescendants: true,
        denyHardDelete: true,
      });
      expect(
        mapThreadBindingRow(tokenRow, new Map([["tok_mapper_scope", summary]])).tokenScopeSummary,
      ).toEqual(summary);

      // mapAttachmentRow requires its derivative context explicitly.
      expect(mapAttachmentRow({
        id: asAttachmentId("att_direct"),
        workspaceId: WS,
        mimeType: "text/plain",
        byteSize: 1,
        sha256: "sha_direct",
        storageKey: "blobs/direct.txt",
        filename: "direct.txt",
        lifecycle: "live",
        uploadedByActorKey: null,
        createdAt: TS,
        updatedAt: TS,
        draftLeaseExpiresAt: null,
        deletedAt: null,
      }, null).extractionStatus).toBe("none");
    } finally {
      ctx.close();
    }
  });

  test("mapDocumentSummaryRow, mapDocumentSyncRow, and loadDocumentTriageMap emit explicit null keys", async () => {
    const ctx = setup();
    try {
      const doc = await ctx.kernel.proseTree.createDocument(WS, {
        spaceId: SPACE,
        kind: "article",
        title: "Explicit null doc",
        contentMarkdown: "",
      });
      ctx.kernel.db
        .insert(documentTriage)
        .values({
          workspaceId: WS,
          documentId: doc.id,
          archived: false,
          snoozedUntil: null,
          markedUnread: false,
          noteMarkdown: null,
          updatedAt: TS,
        })
        .run();
      const row = ctx.kernel.db
        .select()
        .from(documents)
        .where(eq(documents.id, doc.id))
        .get();
      expect(row).toBeDefined();

      const summary = mapDocumentSummaryRow(row!, [], null) as unknown as Record<string, unknown>;
      const synced = mapDocumentSyncRow(row!, [], null) as unknown as Record<string, unknown>;
      const expectedNullKeys = [
        "ownerAttestedAt",
        "ownerAttestedBy",
        "ownerAttestedHash",
        "triage",
        "icon",
        "docStatus",
        "sourceUrl",
        "sourceMeta",
        "properties",
        "trashGeneration",
      ] as const;
      for (const target of [summary, synced]) {
        for (const key of expectedNullKeys) {
          expect(Object.prototype.hasOwnProperty.call(target, key)).toBe(true);
          expect(target[key]).toBeNull();
        }
      }

      const hydrated = hydrateDocumentEntities(
        {
          ctx: { sqlite: ctx.sqlite, db: ctx.kernel.db, tx: ctx.kernel.tx },
          workspaceId: WS,
          scope: syncScope(),
        },
        new Map([[doc.id, 1]]),
      );
      const hydratedDoc = hydrated[0]?.data as Record<string, unknown>;
      expect(hydratedDoc).toBeDefined();
      const triageObj = hydratedDoc.triage as Record<string, unknown> | null;
      expect(triageObj).not.toBeNull();
      expect(Object.prototype.hasOwnProperty.call(triageObj, "noteMarkdown")).toBe(true);
      expect(triageObj?.noteMarkdown).toBeNull();
    } finally {
      ctx.close();
    }
  });

  test("mapSpaceRow emits explicit null keys for icon, color, defaultKind, and guidanceDocId", () => {
    const ctx = setup();
    try {
      const row = ctx.kernel.db
        .select()
        .from(spaces)
        .where(eq(spaces.id, SPACE))
        .get();
      expect(row).toBeDefined();
      const mapped = mapSpaceRow(row!) as unknown as Record<string, unknown>;
      for (const key of ["icon", "color", "defaultKind", "guidanceDocId"] as const) {
        expect(Object.prototype.hasOwnProperty.call(mapped, key)).toBe(true);
        expect(mapped[key]).toBeNull();
      }
    } finally {
      ctx.close();
    }
  });

  test("mapOutlineNodeRow emits explicit null keys for embeddedEntity and mirrorCount", async () => {
    const ctx = setup();
    try {
      const doc = await ctx.kernel.proseTree.createDocument(WS, {
        spaceId: SPACE,
        kind: "outline",
        title: "Outline null keys",
        contentMarkdown: "",
      });
      const node = await ctx.kernel.proseTree.createOutlineNode(WS, {
        documentId: doc.id,
        parentNodeId: null,
        contentMarkdown: "Plain node",
      });
      const row = ctx.kernel.db
        .select()
        .from(outlineNodes)
        .where(eq(outlineNodes.id, node.id))
        .get();
      expect(row).toBeDefined();
      const mapped = mapOutlineNodeRow(row!) as unknown as Record<string, unknown>;
      for (const key of ["embeddedEntity", "mirrorCount"] as const) {
        expect(Object.prototype.hasOwnProperty.call(mapped, key)).toBe(true);
        expect(mapped[key]).toBeNull();
      }
    } finally {
      ctx.close();
    }
  });

  test("mapDocumentAssetRow and mapDocumentAssetSyncRow emit explicit null metadata when blob is absent", () => {
    const rawAsset = {
      id: "ast_null_meta",
      workspaceId: WS,
      attachmentId: "att_missing",
      companionDocumentId: null,
      assetKind: "pdf" as const,
      pageCount: 1,
      annotationsJson: "[]",
      extractedPagesJson: "[]",
      createdAt: TS,
      updatedAt: TS,
    };
    const restAsset = mapDocumentAssetRow(rawAsset, null) as unknown as Record<string, unknown>;
    const syncAsset = mapDocumentAssetSyncRow(rawAsset, null) as unknown as Record<string, unknown>;
    for (const target of [restAsset, syncAsset]) {
      for (const key of ["filename", "mimeType", "byteSize"] as const) {
        expect(Object.prototype.hasOwnProperty.call(target, key)).toBe(true);
        expect(target[key]).toBeNull();
      }
    }
  });

  test("mapWakeEventRow fallback sourcePayload emits explicit nodeId: null", async () => {
    const ctx = setup();
    try {
      const doc = await ctx.kernel.proseTree.createDocument(WS, {
        spaceId: SPACE,
        kind: "article",
        title: "Wake fallback host",
        contentMarkdown: "body",
      });
      ctx.kernel.db
        .insert(threadWakeEvents)
        .values({
          id: "wak_fallback_node_id",
          workspaceId: WS,
          bindingId: null,
          targetType: "document",
          targetId: doc.id,
          targetTitle: "Wake fallback host",
          targetTrashedAt: null,
          commentId: null,
          rootWakeId: null,
          hop: 0,
          senderPrincipalId: null,
          targetAdeKind: null,
          targetExternalThreadId: null,
          targetWorkspacePath: null,
          targetTokenId: null,
          senderKind: "owner",
          senderName: "Owner",
          reason: "comment_sent",
          summary: "Check nodeId",
          formattedPromptText: "Check nodeId",
          sourcePayloadJson: "{invalid-json",
          deliveryStatus: "pending",
          dedupeKey: null,
          attemptCount: 0,
          lastError: null,
          createdAt: TS,
          deliveredAt: null,
          ackedAt: null,
        })
        .run();
      const row = ctx.kernel.db
        .select()
        .from(threadWakeEvents)
        .where(eq(threadWakeEvents.id, "wak_fallback_node_id"))
        .get();
      expect(row).toBeDefined();
      const mapped = mapWakeEventRow(row!);
      const payload = mapped.sourcePayload as unknown as Record<string, unknown>;
      expect(Object.prototype.hasOwnProperty.call(payload, "nodeId")).toBe(true);
      expect(payload.nodeId).toBeNull();
    } finally {
      ctx.close();
    }
  });

  test("mapWakeEventRow preserves nodeId for legacy source_payload_json omitting other nullable keys", async () => {
    const ctx = setup();
    try {
      const doc = await ctx.kernel.proseTree.createDocument(WS, {
        spaceId: SPACE,
        kind: "outline",
        title: "Wake legacy nodeId host",
        contentMarkdown: "",
      });
      const legacyPayload = JSON.stringify({
        kind: "inkade.wake.v2",
        wakeId: "wke_legacy_node_id",
        reason: "comment_sent",
        senderKind: "owner",
        senderName: "Owner",
        target: { entityType: "document", entityId: doc.id },
        targetTitle: "Wake legacy nodeId host",
        nodeId: "nod_legacy_keep",
        summary: "Legacy wake with nodeId",
        createdAt: TS,
      });
      ctx.kernel.db
        .insert(threadWakeEvents)
        .values({
          id: "wke_legacy_node_id",
          workspaceId: WS,
          bindingId: null,
          targetType: "document",
          targetId: doc.id,
          targetTitle: "Wake legacy nodeId host",
          targetTrashedAt: null,
          commentId: null,
          rootWakeId: null,
          hop: 0,
          senderPrincipalId: null,
          targetAdeKind: null,
          targetExternalThreadId: null,
          targetWorkspacePath: null,
          targetTokenId: null,
          senderKind: "owner",
          senderName: "Owner",
          reason: "comment_sent",
          summary: "Legacy wake with nodeId",
          formattedPromptText: "Legacy wake with nodeId",
          sourcePayloadJson: legacyPayload,
          deliveryStatus: "pending",
          dedupeKey: null,
          attemptCount: 0,
          lastError: null,
          createdAt: TS,
          deliveredAt: null,
          ackedAt: null,
        })
        .run();
      const row = ctx.kernel.db
        .select()
        .from(threadWakeEvents)
        .where(eq(threadWakeEvents.id, "wke_legacy_node_id"))
        .get();
      expect(row).toBeDefined();
      const mapped = mapWakeEventRow(row!);
      expect(mapped.sourcePayload.nodeId).toBe(asOutlineNodeId("nod_legacy_keep"));
      expect(mapped.sourcePayload.hop).toBe(0);
      for (const key of ["senderPrincipalId", "commentId", "bindingId", "rootWakeId"] as const) {
        expect(Object.prototype.hasOwnProperty.call(mapped.sourcePayload, key)).toBe(true);
        expect(mapped.sourcePayload[key]).toBeNull();
      }
    } finally {
      ctx.close();
    }
  });

  test("mapThreadBindingRow emits explicit targetTitle: null and non-undefined arrays/pendingApproval", async () => {
    const ctx = setup();
    try {
      const doc = await ctx.kernel.proseTree.createDocument(WS, {
        spaceId: SPACE,
        kind: "article",
        title: "Binding null host",
        contentMarkdown: "body",
      });
      ctx.kernel.db
        .insert(adeThreadBindings)
        .values({
          id: "bnd_mapper_nulls",
          workspaceId: WS,
          spaceId: SPACE,
          targetType: "document",
          targetId: doc.id,
          anchorJson: null,
          adeKind: "codex",
          externalWorkspaceId: null,
          externalThreadId: "thr_mapper_nulls",
          deepLink: null,
          title: "Mapper binding nulls",
          status: "running",
          lastSummary: null,
          unreadResult: false,
          lastSyncedAt: TS,
          createdAt: TS,
          createdByTokenId: null,
          runningSince: null,
          parentBindingId: null,
          progressStepsJson: null,
          activitiesJson: "[]",
          pendingApprovalJson: null,
          steeringQueueJson: null,
          lastAckAt: null,
          cancelRequestedAt: null,
          leaseExpiresAt: null,
          releasedAt: null,
        })
        .run();
      const row = ctx.kernel.db
        .select()
        .from(adeThreadBindings)
        .where(eq(adeThreadBindings.id, "bnd_mapper_nulls"))
        .get();
      const mapped = mapThreadBindingRow(row!, null) as unknown as Record<string, unknown>;
      expect(Object.prototype.hasOwnProperty.call(mapped, "targetTitle")).toBe(true);
      expect(mapped.targetTitle).toBeNull();
      expect(Object.prototype.hasOwnProperty.call(mapped, "pendingApproval")).toBe(true);
      expect(mapped.pendingApproval).toBeNull();
      expect(mapped.progressSteps).toEqual([]);
      expect(mapped.steeringQueue).toEqual([]);
    } finally {
      ctx.close();
    }
  });
});
