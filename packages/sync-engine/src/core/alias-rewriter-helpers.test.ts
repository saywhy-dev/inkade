import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentAssetId,
  asDocumentId,
  asOutlineNodeId,
  asPdfAnnotationId,
  asSpaceId,
  type SyncMutationOp,
} from "@inkade/core";
import {
  buildAliasMap,
  resolveAliasedString,
  resolveEntityRefAlias,
  resolveOptionalString,
  resolveOptionalTypedId,
  resolveTypedId,
  rewriteAnchorWithNodeId,
  rewriteDocOrOutlineOp,
  type DocOrOutlineOp,
} from "./alias-rewriter-helpers.ts";

describe("alias-rewriter-helpers", () => {
  test("resolves chained aliases, terminates safely on cycles, and handles optional/typed IDs", () => {
    const aliases = buildAliasMap([
      { entityType: "document", clientEntityId: "tmp_a", canonicalEntityId: "tmp_b" },
      { entityType: "document", clientEntityId: "tmp_b", canonicalEntityId: "doc_final" },
      { entityType: "document", clientEntityId: "cyc_1", canonicalEntityId: "cyc_2" },
      { entityType: "document", clientEntityId: "cyc_2", canonicalEntityId: "cyc_1" },
    ]);

    expect(resolveAliasedString(aliases, "tmp_a")).toBe("doc_final");
    expect(resolveAliasedString(aliases, "cyc_1")).toBe("cyc_1");
    expect(resolveOptionalString(aliases, null)).toBeNull();
    expect(resolveOptionalString(aliases, undefined)).toBeUndefined();
    expect(resolveOptionalString(aliases, "tmp_a")).toBe("doc_final");
    expect(resolveTypedId(aliases, asDocumentId("tmp_a"), asDocumentId)).toBe(
      asDocumentId("doc_final"),
    );
    expect(resolveTypedId(aliases, asDocumentId("unchanged"), asDocumentId)).toBe(
      asDocumentId("unchanged"),
    );
    expect(resolveOptionalTypedId(aliases, null, asDocumentId)).toBeNull();
    expect(resolveOptionalTypedId(aliases, undefined, asDocumentId)).toBeUndefined();
    expect(resolveOptionalTypedId(aliases, asDocumentId("tmp_a"), asDocumentId)).toBe(
      asDocumentId("doc_final"),
    );
    expect(resolveEntityRefAlias(aliases, "document", "tmp_a")).toBe("doc_final");
  });

  test("rewriteAnchorWithNodeId rewrites matching string nodeId and ignores invalid anchors", () => {
    const aliases = new Map([["tmp_node", "nod_real"]]);
    expect(rewriteAnchorWithNodeId(aliases, null)).toBeNull();
    expect(rewriteAnchorWithNodeId(aliases, { other: 1 })).toEqual({ other: 1 });
    expect(rewriteAnchorWithNodeId(aliases, { nodeId: 123 })).toEqual({ nodeId: 123 });
    expect(rewriteAnchorWithNodeId(aliases, { nodeId: "nod_same" })).toEqual({
      nodeId: "nod_same",
    });
    expect(rewriteAnchorWithNodeId(aliases, { nodeId: "tmp_node", quote: "q" })).toEqual({
      nodeId: asOutlineNodeId("nod_real"),
      quote: "q",
    });
  });

  test("rewriteDocOrOutlineOp rewrites document, asset, outline.batch, prose.patch, and daily.append ops", () => {
    const aliases = new Map([
      ["doc_tmp", "doc_real"],
      ["spc_tmp", "spc_real"],
      ["att_tmp", "att_real"],
      ["nod_tmp", "nod_real"],
      ["ast_tmp", "ast_real"],
      ["ann_tmp", "ann_real"],
    ]);

    const docUpsert = rewriteDocOrOutlineOp(
      {
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId("doc_tmp"),
        payload: {
          spaceId: asSpaceId("spc_tmp"),
          kind: "article",
          title: "Title",
          referencedAttachmentIds: [asAttachmentId("att_tmp")],
        },
      } as unknown as DocOrOutlineOp,
      aliases,
    ) as Extract<SyncMutationOp, { op: "object.upsert" }>;
    expect(docUpsert.entityId).toBe(asDocumentId("doc_real"));
    expect((docUpsert.payload as { spaceId: string }).spaceId).toBe("spc_real");
    expect((docUpsert.payload as { referencedAttachmentIds: string[] }).referencedAttachmentIds).toEqual([
      "att_real",
    ]);

    const assetUpsert = rewriteDocOrOutlineOp(
      {
        op: "object.upsert",
        entityType: "document_asset",
        entityId: asDocumentAssetId("ast_tmp"),
        payload: {
          annotationId: asPdfAnnotationId("ann_tmp"),
          documentId: asDocumentId("doc_tmp"),
          noteNodeId: asOutlineNodeId("nod_tmp"),
        },
      } as unknown as DocOrOutlineOp,
      aliases,
    ) as Extract<SyncMutationOp, { op: "object.upsert" }>;
    expect(assetUpsert.entityId).toBe(asDocumentAssetId("ast_real"));
    expect((assetUpsert.payload as { documentId: string; noteNodeId: string }).documentId).toBe(
      "doc_real",
    );
    expect((assetUpsert.payload as { noteNodeId: string }).noteNodeId).toBe("nod_real");

    const docPatch = rewriteDocOrOutlineOp(
      {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_tmp"),
        patch: { spaceId: asSpaceId("spc_tmp") },
      } as unknown as DocOrOutlineOp,
      aliases,
    ) as Extract<SyncMutationOp, { op: "object.patch" }>;
    expect(docPatch.entityId).toBe(asDocumentId("doc_real"));
    expect((docPatch.patch as { spaceId: string }).spaceId).toBe("spc_real");

    const assetLifecycle = rewriteDocOrOutlineOp(
      {
        op: "object.lifecycle",
        entityType: "document_asset",
        entityId: asDocumentAssetId("ast_tmp"),
        transitionParams: {
          documentId: asDocumentId("doc_tmp"),
          annotationId: asPdfAnnotationId("ann_tmp"),
        },
      } as unknown as DocOrOutlineOp,
      aliases,
    ) as Extract<SyncMutationOp, { op: "object.lifecycle" }>;
    expect(assetLifecycle.entityId).toBe(asDocumentAssetId("ast_real"));

    const docLifecycle = rewriteDocOrOutlineOp(
      {
        op: "object.lifecycle",
        entityType: "document",
        entityId: asDocumentId("doc_tmp"),
      } as unknown as DocOrOutlineOp,
      aliases,
    ) as Extract<SyncMutationOp, { op: "object.lifecycle" }>;
    expect(docLifecycle.entityId).toBe(asDocumentId("doc_real"));

    const prose = rewriteDocOrOutlineOp(
      {
        op: "prose.patch",
        documentId: asDocumentId("doc_tmp"),
        referencedAttachmentIds: [asAttachmentId("att_tmp")],
      } as unknown as DocOrOutlineOp,
      aliases,
    ) as Extract<SyncMutationOp, { op: "prose.patch" }>;
    expect(prose.documentId).toBe(asDocumentId("doc_real"));
    expect(prose.referencedAttachmentIds).toEqual([asAttachmentId("att_real")]);

    const batch = rewriteDocOrOutlineOp(
      {
        op: "outline.batch",
        entityId: asDocumentId("doc_tmp"),
        operations: [
          {
            op: "create",
            documentId: asDocumentId("doc_tmp"),
            id: asOutlineNodeId("nod_tmp"),
            parentNodeId: "nod_tmp",
            afterNodeId: "nod_tmp",
            beforeNodeId: null,
            mirrorOfNodeId: "nod_tmp",
            embeddedEntity: { entityType: "document", entityId: "doc_tmp" },
          },
          {
            op: "update",
            documentId: asDocumentId("doc_tmp"),
            nodeId: asOutlineNodeId("nod_tmp"),
            mirrorOfNodeId: "nod_tmp",
            rolledOverToDocId: asDocumentId("doc_tmp"),
            embeddedEntity: { entityType: "document", entityId: "doc_tmp" },
          },
          {
            op: "move",
            documentId: asDocumentId("doc_tmp"),
            nodeId: asOutlineNodeId("nod_tmp"),
            parentNodeId: "nod_tmp",
            afterNodeId: "nod_tmp",
            beforeNodeId: "nod_tmp",
          },
          {
            op: "delete",
            documentId: asDocumentId("doc_tmp"),
            nodeId: asOutlineNodeId("nod_tmp"),
          },
        ],
      } as unknown as DocOrOutlineOp,
      aliases,
    ) as Extract<SyncMutationOp, { op: "outline.batch" }>;
    expect(batch.entityId).toBe(asDocumentId("doc_real"));
    expect(batch.operations[0]?.documentId).toBe(asDocumentId("doc_real"));
    expect(batch.operations[0]?.op === "create" && batch.operations[0].afterNodeId).toBe("nod_real");
    expect(batch.operations[1]?.op === "update" && batch.operations[1].rolledOverToDocId).toBe(
      asDocumentId("doc_real"),
    );
    expect(batch.operations[3]?.documentId).toBe(asDocumentId("doc_real"));
    expect(batch.operations[3]?.op === "delete" && batch.operations[3].nodeId).toBe(
      asOutlineNodeId("nod_real"),
    );

    const daily = rewriteDocOrOutlineOp(
      {
        op: "daily.append",
        entityId: "doc_tmp",
        nodeId: asOutlineNodeId("nod_tmp"),
        input: {
          parentNodeId: asOutlineNodeId("nod_tmp"),
          embeddedEntity: { entityType: "document", entityId: "doc_tmp" },
        },
      } as unknown as DocOrOutlineOp,
      aliases,
    ) as Extract<SyncMutationOp, { op: "daily.append" }>;
    expect(daily.entityId).toBe("doc_real");
    expect(daily.nodeId).toBe(asOutlineNodeId("nod_real"));
    expect(daily.input.parentNodeId).toBe(asOutlineNodeId("nod_real"));
    expect(daily.input.embeddedEntity?.entityId).toBe("doc_real");
  });
});
