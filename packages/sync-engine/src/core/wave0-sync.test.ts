import { describe, expect, it } from "bun:test";
import { asAttachmentId, asDocumentId, asSpaceId } from "@inkade/core";
import { inferSyncEntityTypeFromOp, rewriteOpWithAliases } from "./alias-rewriter.ts";
import { mergePatchMetaOp } from "./compactor-merge.ts";
import { deriveMutationDependencies } from "./dependency-graph.ts";
import { derivePartitionKey, getOpTier } from "./partitioner.ts";
import type { OutboxMutationRecord } from "../types/index.ts";

describe("Wave 0A sync engine extensions", () => {
  it("routes, infers, and rewrites tag.upsert_meta and attachment.bind_document cleanly", () => {
    const localDocId = asDocumentId("doc_local_1");
    const canonicalDocId = asDocumentId("doc_srv_1");
    const attId = asAttachmentId("att_1");

    const tagOp = {
      kind: "tag.upsert_meta" as const,
      entityId: "roadmap",
      input: { color: "#3b82f6", description: "Launch milestone" },
    };
    expect(inferSyncEntityTypeFromOp(tagOp)).toBe("workspace_tag");
    expect(derivePartitionKey(tagOp)).toBe("tag:roadmap");
    expect(getOpTier(tagOp)).toBe(4);

    const bindOp = {
      kind: "attachment.bind_document" as const,
      entityId: attId,
      documentId: localDocId,
    };
    expect(inferSyncEntityTypeFromOp(bindOp)).toBe("attachment_meta");
    expect(derivePartitionKey(bindOp)).toBe(`doc:${localDocId}`);
    expect(getOpTier(bindOp)).toBe(4);

    const rewritten = rewriteOpWithAliases(bindOp, new Map([[localDocId, canonicalDocId]]));
    expect(rewritten).toEqual({
      kind: "attachment.bind_document",
      entityId: attId,
      documentId: canonicalDocId,
    });

    const createRecord: OutboxMutationRecord = {
      mutationId: "mut_create_1",
      clientId: "cli_1",
      clientSeq: 1,
      partitionKey: `doc:${localDocId}`,
      dependsOn: [],
      nextRetryAt: 0,
      createdAt: "2026-12-11T00:00:00.000Z",
      updatedAt: "2026-12-11T00:00:00.000Z",
      status: "pending",
      retryCount: 0,
      op: {
        kind: "document.create",
        entityId: localDocId,
        input: { spaceId: asSpaceId("spc_1"), kind: "article", title: "Draft" },
      },
    };
    expect(deriveMutationDependencies(bindOp, [createRecord])).toEqual(["mut_create_1"]);
  });

  it("preserves and coalesces document icon and docStatus in mergePatchMetaOp", () => {
    const docId = asDocumentId("doc_1");
    const merged = mergePatchMetaOp(
      {
        kind: "document.patch_meta",
        entityId: docId,
        patch: { icon: "📐", docStatus: "draft" },
      },
      {
        kind: "document.patch_meta",
        entityId: docId,
        patch: { docStatus: "evergreen" },
      },
    );
    expect(merged.patch.icon).toBe("📐");
    expect(merged.patch.docStatus).toBe("evergreen");

    const clearedIcon = mergePatchMetaOp(merged, {
      kind: "document.patch_meta",
      entityId: docId,
      patch: { icon: null },
    });
    expect(clearedIcon.patch.icon).toBeNull();
    expect(clearedIcon.patch.docStatus).toBe("evergreen");
  });
});
