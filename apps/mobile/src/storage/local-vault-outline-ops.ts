import {
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  isOpenEntityType,
  isPlainRecord,
  stripMarkdownToPlainText,
  type OutlineNode,
} from "@inkade/core";
import type { SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import {
  collectOutlineTextInTx,
  readExistingVersionInTx,
  readStr,
  readStrOrEmpty,
  readTagsFromData,
  upsertDocumentFtsInTx,
  upsertLocalEntityRowInTx,
} from "./local-vault-sqlite-ops.ts";

const DOC_TYPE = CORE_ENTITY_TYPES.byKey.Document;
const OUTLINE_NODE_TYPE = CORE_ENTITY_TYPES.byKey.OutlineNode;

export interface LocalVaultOutlineNodeInput {
  readonly id: string;
  readonly parentNodeId?: string | null | undefined;
  readonly orderKey?: string | undefined;
  readonly contentMarkdown?: string | undefined;
  readonly noteMarkdown?: string | undefined;
  readonly checked?: boolean | null | undefined;
  readonly collapsed?: boolean | undefined;
  readonly authorType?: OutlineNode["authorType"] | undefined;
  readonly authorId?: string | null | undefined;
  readonly sourceBindingId?: string | null | undefined;
  readonly mirrorOfNodeId?: string | null | undefined;
  readonly rolledOverToDocId?: string | null | undefined;
  readonly embeddedEntity?: OutlineNode["embeddedEntity"] | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export type LocalOutlineNodePatchOp =
  | { readonly op: "upsert"; readonly node: LocalVaultOutlineNodeInput }
  | { readonly op: "delete"; readonly nodeId: string };

function readNullableBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function readPreservedStringOrNull(
  provided: string | null | undefined,
  existingData: Record<string, unknown>,
  key: string,
): string | null {
  if (provided !== undefined) return provided;
  return readStr(existingData, key);
}

function readPreservedEmbeddedEntity(
  provided: OutlineNode["embeddedEntity"] | undefined,
  existingData: Record<string, unknown>,
): OutlineNode["embeddedEntity"] {
  if (provided !== undefined) return provided;
  const raw = existingData["embeddedEntity"];
  if (!isPlainRecord(raw)) return null;
  const entityType = raw["entityType"];
  const entityId = raw["entityId"];
  if (
    typeof entityType !== "string" ||
    !isOpenEntityType(entityType) ||
    typeof entityId !== "string" ||
    entityId.trim().length === 0
  ) {
    return null;
  }
  return { entityType, entityId };
}

function buildOutlineNodeData(
  existingData: Record<string, unknown>,
  documentId: string,
  node: LocalVaultOutlineNodeInput,
  nowIso: string,
): { readonly data: Record<string, unknown>; readonly updatedAt: string } {
  const nodeUpdatedAt = node.updatedAt ?? nowIso;
  const contentMarkdown =
    node.contentMarkdown !== undefined
      ? node.contentMarkdown
      : readStrOrEmpty(existingData, "contentMarkdown");
  const noteMarkdown =
    node.noteMarkdown !== undefined
      ? node.noteMarkdown
      : readStrOrEmpty(existingData, "noteMarkdown");
  const checked =
    node.checked !== undefined ? node.checked : readNullableBoolean(existingData["checked"]);
  const collapsed =
    node.collapsed !== undefined ? node.collapsed : existingData["collapsed"] === true;
  const createdAt = node.createdAt ?? readStr(existingData, "createdAt") ?? nodeUpdatedAt;
  const data: Record<string, unknown> = {
    ...existingData,
    id: node.id,
    documentId,
    parentNodeId: node.parentNodeId !== undefined ? node.parentNodeId : readStr(existingData, "parentNodeId"),
    orderKey:
      node.orderKey !== undefined
        ? node.orderKey
        : (readStr(existingData, "orderKey") ?? "a0"),
    contentMarkdown,
    contentText: stripMarkdownToPlainText(contentMarkdown),
    noteMarkdown,
    noteText: stripMarkdownToPlainText(noteMarkdown),
    checked,
    collapsed,
    authorType:
      node.authorType !== undefined
        ? node.authorType
        : (readStr(existingData, "authorType") ?? "human"),
    authorId: readPreservedStringOrNull(node.authorId, existingData, "authorId"),
    sourceBindingId: readPreservedStringOrNull(
      node.sourceBindingId,
      existingData,
      "sourceBindingId",
    ),
    mirrorOfNodeId: readPreservedStringOrNull(
      node.mirrorOfNodeId,
      existingData,
      "mirrorOfNodeId",
    ),
    rolledOverToDocId: readPreservedStringOrNull(
      node.rolledOverToDocId,
      existingData,
      "rolledOverToDocId",
    ),
    embeddedEntity: readPreservedEmbeddedEntity(node.embeddedEntity, existingData),
    deletedAt: null,
    createdAt,
    updatedAt: nodeUpdatedAt,
  };
  return { data, updatedAt: nodeUpdatedAt };
}

export async function patchLocalVaultOutlineNodesInTx(
  tx: SqliteExecutor,
  documentId: string,
  operations: readonly LocalOutlineNodePatchOp[],
  nowIso: string,
): Promise<{ readonly docSpaceId: string | null }> {
  const parentDoc = await readExistingVersionInTx(tx, DOC_TYPE, documentId);
  const docSpaceId = parentDoc ? readStr(parentDoc.data, "spaceId") : null;

  for (const op of operations) {
    if (op.op === "delete") {
      const existing = await readExistingVersionInTx(tx, OUTLINE_NODE_TYPE, op.nodeId);
      if (!existing) continue;
      await upsertLocalEntityRowInTx(tx, {
        entityType: OUTLINE_NODE_TYPE,
        entityId: op.nodeId,
        spaceId: docSpaceId,
        scopeRootType: DOC_TYPE,
        scopeRootId: documentId,
        version: existing.version + 1,
        updatedAt: nowIso,
        data: { ...existing.data, deletedAt: nowIso, updatedAt: nowIso },
      });
      continue;
    }
    const existing = await readExistingVersionInTx(tx, OUTLINE_NODE_TYPE, op.node.id);
    const existingData = existing ? existing.data : {};
    const built = buildOutlineNodeData(existingData, documentId, op.node, nowIso);
    await upsertLocalEntityRowInTx(tx, {
      entityType: OUTLINE_NODE_TYPE,
      entityId: op.node.id,
      spaceId: docSpaceId,
      scopeRootType: DOC_TYPE,
      scopeRootId: documentId,
      version: (existing?.version ?? 0) + 1,
      updatedAt: built.updatedAt,
      data: built.data,
    });
  }

  if (parentDoc) {
    const outlineText = await collectOutlineTextInTx(tx, documentId);
    const baseBody =
      readStr(parentDoc.data, "contentText") ?? readStrOrEmpty(parentDoc.data, "contentMarkdown");
    await upsertDocumentFtsInTx(tx, {
      id: documentId,
      spaceId: docSpaceId ?? "spc_unknown",
      updatedAt: nowIso,
      title: readStrOrEmpty(parentDoc.data, "title"),
      tags: readTagsFromData(parentDoc.data),
      body: outlineText ? `${baseBody}\n${outlineText}` : baseBody,
      trashedAt: readStr(parentDoc.data, "trashedAt"),
      visibility: readStr(parentDoc.data, "visibility") ?? DOCUMENT_VISIBILITIES.byKey.User,
    });
  }
  return { docSpaceId };
}
