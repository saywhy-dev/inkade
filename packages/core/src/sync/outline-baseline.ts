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
import { OUTLINE_CONCURRENT_FIELDS } from "../types/outline.ts";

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
      if (op.op === "create" && op.id) {
        projected.set(op.id, {
          id: op.id,
          documentId,
          parentNodeId: null,
          orderKey: "",
          contentMarkdown: op.contentMarkdown ?? "",
          contentText: "",
          noteMarkdown: op.noteMarkdown,
          checked: op.checked ?? null,
          collapsed: op.collapsed ?? false,
          authorType: op.authorType ?? "human",
          authorId: null,
          sourceBindingId: null,
          mirrorOfNodeId: (op.mirrorOfNodeId ?? null) as OutlineNodeId | null,
          embeddedEntity: op.embeddedEntity ?? null,
          createdAt: new Date(0).toISOString(),
          updatedAt: new Date(0).toISOString(),
          deletedAt: null,
        });
      }
      continue;
    }
    const baseline = op;
    const baselineProvided =
      baseline.baseFields !== undefined ||
      baseline.baseUpdatedAt !== undefined ||
      baseline.baseDeletedAt !== undefined;
    if (!baselineProvided) continue;

    const node = projected.get(baseline.nodeId);
    if (!node || node.deletedAt !== null) {
      const localDeleted = baseline.baseDeletedAt !== null;
      const unrelatedDeletion =
        node !== undefined &&
        (baseline.op === "delete" || localDeleted) &&
        OUTLINE_CONCURRENT_FIELDS.every(
          (field) =>
            !hasBaselineField(baseline.baseFields, field) ||
            canonicalFieldValue(field, readField(node, field)) ===
              canonicalFieldValue(field, baseline.baseFields?.[field]),
        );
      if (node && unrelatedDeletion) continue;
      conflicts.push(
        conflictFor(documentId, serverVersion, node ?? {
          id: baseline.nodeId,
          documentId,
          parentNodeId: null,
          orderKey: "",
          contentMarkdown: baseline.baseFields?.contentMarkdown ?? "",
          contentText: "",
          checked: null,
          collapsed: false,
          authorType: "human",
          authorId: null,
          sourceBindingId: null,
          deletedAt: baseline.baseDeletedAt ?? null,
          createdAt: "",
          updatedAt: baseline.baseUpdatedAt ?? "",
        }, baseline, "edit_after_delete", [
          {
            field: "deletedAt",
            baseValue: baseline.baseDeletedAt ?? null,
            serverValue: node?.deletedAt ?? "missing",
            localValue: baseline.op === "update" ? "edit" : "delete",
          },
        ]),
      );
      continue;
    }

    if (baseline.op === "delete") {
      const diverged = OUTLINE_CONCURRENT_FIELDS.filter(
        (field) =>
          hasBaselineField(baseline.baseFields, field) &&
          canonicalFieldValue(field, readField(node, field)) !==
            canonicalFieldValue(field, baseline.baseFields?.[field]),
      );
      const updatedAtDiverged =
        baseline.baseUpdatedAt !== undefined && baseline.baseUpdatedAt !== node.updatedAt;
      if (diverged.length === 0 && !updatedAtDiverged) continue;
      conflicts.push(
        conflictFor(documentId, serverVersion, node, baseline, "delete_after_edit", [
          ...diverged.map((field) => ({
            field,
            baseValue: baseline.baseFields?.[field] ?? null,
            serverValue: readField(node, field) ?? null,
            localValue: "deleted",
          })),
          ...(diverged.length === 0 && updatedAtDiverged
            ? [{ field: "deletedAt" as const, baseValue: baseline.baseUpdatedAt, serverValue: node.updatedAt, localValue: "deleted" }]
            : []),
        ]),
      );
      continue;
    }

    const diverged: Array<{
      field: OutlineBatchConflict["fields"][number]["field"];
      baseValue: unknown;
      serverValue: unknown;
      localValue: unknown;
    }> = [];
    const next = { ...node };
    for (const field of OUTLINE_CONCURRENT_FIELDS) {
      const newValue = readField(baseline, field);
      if (newValue === undefined) continue;
      if (canonicalFieldValue(field, newValue) === canonicalFieldValue(field, readField(node, field))) {
        continue;
      }
      if (!hasBaselineField(baseline.baseFields, field)) continue;
      const baseValue = baseline.baseFields?.[field];
      if (canonicalFieldValue(field, readField(node, field)) !== canonicalFieldValue(field, baseValue)) {
        diverged.push({
          field,
          baseValue: baseValue ?? null,
          serverValue: readField(node, field) ?? null,
          localValue: newValue,
        });
      }
    }
    if (diverged.length > 0) {
      conflicts.push(conflictFor(documentId, serverVersion, node, baseline, "field_diverged", diverged));
      continue;
    }
    for (const field of OUTLINE_CONCURRENT_FIELDS) {
      const newValue = readField(baseline, field);
      if (newValue === undefined) continue;
      Object.assign(next, { [field]: newValue });
    }
    projected.set(next.id, next);
  }

  return conflicts;
}

export { canonicalFieldValue as canonicalOutlineFieldValue };
