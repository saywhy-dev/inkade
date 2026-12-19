import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  asAttachmentId,
  asSpaceId,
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
import { mapAttachmentRow } from "./mappers/assets.ts";
import { mapOutlineNodeRow } from "./mappers/documents.ts";
import { hydrateAttachmentEntities, hydrateOutlineNodeEntities } from "./sync-hydrate-documents.ts";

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
      expect(plainNode.embeddedEntity).toBeUndefined();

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
});
