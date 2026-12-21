/**
 * Shared outline field-baseline contract.
 *
 * Every outline edit carries the field values observed by the client before its own change. The
 * server compares those values with the authoritative node inside the same transaction, so
 * concurrent edits on distinct fields/nodes merge while divergent edits on the same field become
 * an explicit conflict instead of a silent last-write-wins overwrite.
 */
import type { DocumentId, OutlineNodeId } from "../ids.ts";
import type {
  OutlineBatchConflict,
  OutlineConcurrentField,
  OutlineNode,
  OutlineNodeBaselineFields,
  SyncOutlineBatchOperation,
} from "../types/index.ts";
import { OUTLINE_CONCURRENT_FIELDS } from "../domain-constants-pure.ts";

export interface OutlineNodeBaselineSnapshot {
  readonly baseFields: OutlineNodeBaselineFields;
  readonly baseUpdatedAt: string;
  readonly baseDeletedAt: string | null;
}

export function outlineBaselineFromNode(node: OutlineNode): OutlineNodeBaselineSnapshot {
  return {
    baseFields: {
      contentMarkdown: node.contentMarkdown,
      noteMarkdown: node.noteMarkdown ?? null,
      checked: node.checked,
      collapsed: node.collapsed,
      embeddedEntity: node.embeddedEntity ?? null,
      mirrorOfNodeId: node.mirrorOfNodeId ?? null,
      rolledOverToDocId: node.rolledOverToDocId ?? null,
    },
    baseUpdatedAt: node.updatedAt,
    baseDeletedAt: node.deletedAt,
  };
}

type BaselineOperation = Extract<SyncOutlineBatchOperation, { readonly op: "update" | "delete" }>;

/** Attach the pre-edit snapshot to every update/delete that does not already carry one. */
export function withOutlineBatchBaselines(
  operations: readonly SyncOutlineBatchOperation[],
  nodes: readonly OutlineNode[],
): readonly SyncOutlineBatchOperation[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return operations.map((op) => {
    if (op.op !== "update" && op.op !== "delete") return op;
    if (op.baseFields !== undefined || op.baseDeletedAt !== undefined) return op;
    const node = byId.get(op.nodeId);
    if (!node) return op;
    return { ...op, ...outlineBaselineFromNode(node) };
  });
}

function stableValue(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableValue).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableValue(record[key])}`)
    .join(",")}}`;
}

function canonicalFieldValue(field: OutlineConcurrentField, value: unknown): string {
  if (field === "embeddedEntity") return stableValue(value ?? null);
  if (field === "collapsed") return value === true ? "true" : "false";
  return stableValue(value ?? null);
}

function readField(value: object, field: OutlineConcurrentField): unknown {
  return (value as Record<string, unknown>)[field];
}

function hasBaselineField(fields: OutlineNodeBaselineFields | undefined, field: OutlineConcurrentField): boolean {
  return fields !== undefined && Object.hasOwn(fields, field) && fields[field] !== undefined;
}

function conflictFor(
  documentId: DocumentId,
  serverVersion: number,
  node: OutlineNode,
  op: BaselineOperation,
  kind: OutlineBatchConflict["kind"],
  fields: OutlineBatchConflict["fields"],
): OutlineBatchConflict {
  const baseContentMarkdown = op.baseFields?.contentMarkdown ?? "";
  return {
    documentId,
    nodeId: node.id,
    kind,
    fields,
    baseVersion: serverVersion,
    serverVersion,
    ...(node.updatedAt ? { serverUpdatedAt: node.updatedAt } : {}),
    serverNode: node,
    baseContentMarkdown,
    serverContentMarkdown: node.contentMarkdown,
    localContentMarkdown:
      op.op === "update" ? (op.contentMarkdown ?? baseContentMarkdown) : baseContentMarkdown,
  };
}

function buildSyntheticCreatedNode(
  documentId: DocumentId,
  op: Extract<SyncOutlineBatchOperation, { readonly op: "create" }>,
): OutlineNode {
  const epochIso = new Date(0).toISOString();
  return {
    id: op.id!,
    documentId,
    parentNodeId: null,
    orderKey: "",
    contentMarkdown: op.contentMarkdown ?? "",
    contentText: "",
    noteMarkdown: op.noteMarkdown !== undefined ? op.noteMarkdown : "",
    noteText: "",
    checked: op.checked ?? null,
    collapsed: op.collapsed ?? false,
    authorType: op.authorType ?? "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: (op.mirrorOfNodeId ?? null) as OutlineNodeId | null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: op.embeddedEntity ?? null,
    createdAt: epochIso,
    updatedAt: epochIso,
    deletedAt: null,
  };
}

function buildFallbackMissingNode(documentId: DocumentId, baseline: BaselineOperation): OutlineNode {
  return {
    id: baseline.nodeId,
    documentId,
    parentNodeId: null,
    orderKey: "",
    contentMarkdown: baseline.baseFields?.contentMarkdown ?? "",
    contentText: "",
    noteMarkdown: "",
    noteText: "",
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
    deletedAt: baseline.baseDeletedAt ?? null,
    createdAt: "",
    updatedAt: baseline.baseUpdatedAt ?? "",
  };
}

function evaluateMissingOrDeletedTarget(
  documentId: DocumentId,
  serverVersion: number,
  node: OutlineNode | undefined,
  baseline: BaselineOperation,
): OutlineBatchConflict | null {
  const localDeleted =
    typeof baseline.baseDeletedAt === "string" &&
    node !== undefined &&
    baseline.baseDeletedAt === node.deletedAt;
  const fieldsMatch =
    node !== undefined &&
    OUTLINE_CONCURRENT_FIELDS.every(
      (field) =>
        !hasBaselineField(baseline.baseFields, field) ||
        canonicalFieldValue(field, readField(node, field)) ===
          canonicalFieldValue(field, baseline.baseFields?.[field]),
    );
  if (node && (baseline.op === "delete" || localDeleted) && fieldsMatch) return null;
  return conflictFor(
    documentId,
    serverVersion,
    node ?? buildFallbackMissingNode(documentId, baseline),
    baseline,
    "edit_after_delete",
    [
      {
        field: "deletedAt",
        baseValue: baseline.baseDeletedAt ?? null,
        serverValue: node?.deletedAt ?? "missing",
        localValue: baseline.op === "update" ? "edit" : "delete",
      },
    ],
  );
}

function evaluateDeleteAgainstLiveNode(
  documentId: DocumentId,
  serverVersion: number,
  node: OutlineNode,
  baseline: Extract<BaselineOperation, { readonly op: "delete" }>,
): OutlineBatchConflict | null {
  const diverged = OUTLINE_CONCURRENT_FIELDS.filter(
    (field) =>
      hasBaselineField(baseline.baseFields, field) &&
      canonicalFieldValue(field, readField(node, field)) !==
        canonicalFieldValue(field, baseline.baseFields?.[field]),
  );
  const updatedAtDiverged =
    baseline.baseUpdatedAt !== undefined && baseline.baseUpdatedAt !== node.updatedAt;
  if (diverged.length === 0 && !updatedAtDiverged) return null;
  return conflictFor(documentId, serverVersion, node, baseline, "delete_after_edit", [
    ...diverged.map((field) => ({
      field,
      baseValue: baseline.baseFields?.[field] ?? null,
      serverValue: readField(node, field) ?? null,
      localValue: "deleted",
    })),
    ...(diverged.length === 0 && updatedAtDiverged
      ? [{ field: "deletedAt" as const, baseValue: baseline.baseUpdatedAt, serverValue: node.updatedAt, localValue: "deleted" }]
      : []),
  ]);
}

function evaluateUpdateAgainstLiveNode(
  documentId: DocumentId,
  serverVersion: number,
  node: OutlineNode,
  baseline: Extract<BaselineOperation, { readonly op: "update" }>,
  projected: Map<OutlineNodeId, OutlineNode>,
): OutlineBatchConflict | null {
  const diverged: Array<{
    field: OutlineBatchConflict["fields"][number]["field"];
    baseValue: unknown;
    serverValue: unknown;
    localValue: unknown;
  }> = [];
  for (const field of OUTLINE_CONCURRENT_FIELDS) {
    const newValue = readField(baseline, field);
    if (newValue === undefined) continue;
    if (canonicalFieldValue(field, newValue) === canonicalFieldValue(field, readField(node, field))) continue;
    if (!hasBaselineField(baseline.baseFields, field)) continue;
    const baseValue = baseline.baseFields?.[field];
    if (canonicalFieldValue(field, readField(node, field)) !== canonicalFieldValue(field, baseValue)) {
      diverged.push({ field, baseValue: baseValue ?? null, serverValue: readField(node, field) ?? null, localValue: newValue });
    }
  }
  if (diverged.length > 0) {
    return conflictFor(documentId, serverVersion, node, baseline, "field_diverged", diverged);
  }
  const next = { ...node };
  for (const field of OUTLINE_CONCURRENT_FIELDS) {
    const newValue = readField(baseline, field);
    if (newValue !== undefined) Object.assign(next, { [field]: newValue });
  }
  projected.set(next.id, next);
  return null;
}

/**
 * Pure compare step shared by online `outline.batch` and offline `sync.push` outline batches.
 * `serverNodes` must be the authoritative nodes loaded inside the write transaction, and the
 * returned projections must be applied by the caller in operation order for multi-op batches.
 */
export function evaluateOutlineBatchBaselines(
  documentId: DocumentId,
  operations: readonly SyncOutlineBatchOperation[],
  serverNodes: readonly OutlineNode[],
  serverVersion: number,
): readonly OutlineBatchConflict[] {
  const projected = new Map(serverNodes.map((node) => [node.id, { ...node }]));
  const conflicts: OutlineBatchConflict[] = [];

  for (const op of operations) {
    if (op.op !== "update" && op.op !== "delete") {
      if (op.op === "create" && op.id) projected.set(op.id, buildSyntheticCreatedNode(documentId, op));
      continue;
    }
    const baselineProvided =
      op.baseFields !== undefined || op.baseUpdatedAt !== undefined || op.baseDeletedAt !== undefined;
    if (!baselineProvided) continue;

    const node = projected.get(op.nodeId);
    let conflict: OutlineBatchConflict | null;
    if (!node || node.deletedAt !== null) {
      conflict = evaluateMissingOrDeletedTarget(documentId, serverVersion, node, op);
    } else if (op.op === "delete") {
      conflict = evaluateDeleteAgainstLiveNode(documentId, serverVersion, node, op);
    } else {
      conflict = evaluateUpdateAgainstLiveNode(documentId, serverVersion, node, op, projected);
    }
    if (conflict) conflicts.push(conflict);
  }

  return conflicts;
}

export { canonicalFieldValue as canonicalOutlineFieldValue };
