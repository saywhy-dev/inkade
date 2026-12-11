import type { DocumentId, SpaceId, SyncMutationOp } from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";

export interface DeriveDependenciesOptions {
  readonly excludeMutationId?: string | undefined;
  readonly maxClientSeq?: number | undefined;
}

function addDocumentCreateDeps(
  deps: Set<string>,
  documentId: DocumentId,
  candidates: readonly OutboxMutationRecord[],
): void {
  for (const m of candidates) {
    if (m.op.kind === "document.create" && m.op.entityId === documentId) {
      deps.add(m.mutationId);
    }
  }
}

function addSpaceDeps(
  deps: Set<string>,
  spaceId: SpaceId,
  candidates: readonly OutboxMutationRecord[],
  includeSchemas: boolean,
): void {
  for (const m of candidates) {
    if (m.op.kind === "space.upsert" && m.op.entityId === spaceId) {
      deps.add(m.mutationId);
    }
    if (
      includeSchemas &&
      m.op.kind === "space_property_schema.upsert" &&
      m.op.spaceId === spaceId
    ) {
      deps.add(m.mutationId);
    }
  }
}

function addMatchingKindEntityDeps(
  deps: Set<string>,
  candidates: readonly OutboxMutationRecord[],
  kind: SyncMutationOp["kind"],
  entityId: string,
): void {
  for (const m of candidates) {
    if (m.op.kind === kind && "entityId" in m.op && m.op.entityId === entityId) {
      deps.add(m.mutationId);
    }
  }
}

function addOutlineMirrorAndTargetDocDeps(
  deps: Set<string>,
  op: Extract<SyncMutationOp, { kind: "outline.batch" }>,
  candidates: readonly OutboxMutationRecord[],
): void {
  const mirrorNodeIds = new Set<string>();
  for (const subOp of op.operations) {
    if (subOp.documentId) {
      addDocumentCreateDeps(deps, subOp.documentId, candidates);
    }
    if (subOp.op === "update" && subOp.rolledOverToDocId) {
      addDocumentCreateDeps(deps, subOp.rolledOverToDocId, candidates);
    }
    if ((subOp.op === "create" || subOp.op === "update") && subOp.mirrorOfNodeId) {
      mirrorNodeIds.add(subOp.mirrorOfNodeId);
    }
  }
  if (mirrorNodeIds.size === 0) return;

  for (const m of candidates) {
    if (m.op.kind === "outline.batch") {
      const createsMirror = m.op.operations.some(
        (sub) => sub.op === "create" && sub.id !== undefined && mirrorNodeIds.has(sub.id),
      );
      if (createsMirror) {
        deps.add(m.mutationId);
        addDocumentCreateDeps(deps, m.op.entityId, candidates);
        for (const sub of m.op.operations) {
          if (sub.op === "create" && sub.id && mirrorNodeIds.has(sub.id) && sub.documentId) {
            addDocumentCreateDeps(deps, sub.documentId, candidates);
          }
        }
      }
    } else if (m.op.kind === "daily.append" && mirrorNodeIds.has(m.op.nodeId)) {
      deps.add(m.mutationId);
      for (const docMut of candidates) {
        if (
          docMut.op.kind === "document.create" &&
          (docMut.op.dailyDate ?? docMut.op.input.dailyDate) === m.op.date
        ) {
          deps.add(docMut.mutationId);
        }
      }
    }
  }
}

function addAnnotationAndHighlightDeps(
  deps: Set<string>,
  op: Extract<
    SyncMutationOp,
    {
      kind:
        | "highlight.create"
        | "highlight.patch"
        | "highlight.delete"
        | "highlight_comment.create"
        | "highlight_comment.delete"
        | "pdf_annotation.upsert"
        | "pdf_annotation.delete";
    }
  >,
  candidates: readonly OutboxMutationRecord[],
): void {
  addDocumentCreateDeps(deps, op.documentId, candidates);
  if (op.kind === "highlight.patch" || op.kind === "highlight.delete") {
    addMatchingKindEntityDeps(deps, candidates, "highlight.create", op.entityId);
  } else if (op.kind === "highlight_comment.create") {
    addMatchingKindEntityDeps(deps, candidates, "highlight.create", op.highlightId);
  } else if (op.kind === "highlight_comment.delete") {
    addMatchingKindEntityDeps(deps, candidates, "highlight_comment.create", op.entityId);
  } else if (op.kind === "pdf_annotation.delete") {
    addMatchingKindEntityDeps(deps, candidates, "pdf_annotation.upsert", op.entityId);
  }
}

function addTopologyAndViewDeps(
  deps: Set<string>,
  op: Extract<
    SyncMutationOp,
    {
      kind:
        | "space.upsert"
        | "space.archive"
        | "space.delete"
        | "space_property_schema.upsert"
        | "saved_view.upsert";
    }
  >,
  candidates: readonly OutboxMutationRecord[],
): void {
  switch (op.kind) {
    case "space.upsert": {
      const parentId = op.input.parentId;
      if (parentId !== undefined && parentId !== null && parentId !== op.entityId) {
        addSpaceDeps(deps, parentId, candidates, false);
      }
      return;
    }
    case "space.archive":
    case "space.delete": {
      addMatchingKindEntityDeps(deps, candidates, "space.upsert", op.entityId);
      return;
    }
    case "space_property_schema.upsert": {
      if (op.spaceId !== undefined) {
        addSpaceDeps(deps, op.spaceId, candidates, false);
      }
      if (op.templateId !== undefined) {
        addMatchingKindEntityDeps(deps, candidates, "document_template.upsert", op.templateId);
      }
      return;
    }
    case "saved_view.upsert": {
      const spaceId = op.input.filter?.spaceId;
      if (spaceId !== undefined) {
        addSpaceDeps(deps, spaceId, candidates, false);
      }
      const taskSpaceId = op.input.filter?.taskFilter?.spaceId;
      if (taskSpaceId !== undefined) {
        addSpaceDeps(deps, taskSpaceId, candidates, false);
      }
    }
  }
}

/**
 * Automatically computes causal `dependsOn` mutation IDs against existing unsettled outbox records.
 */
export function deriveMutationDependencies(
  op: SyncMutationOp,
  existingMutations: readonly OutboxMutationRecord[],
  excludeOrOptions?: string | DeriveDependenciesOptions,
): readonly string[] {
  const opts: DeriveDependenciesOptions =
    typeof excludeOrOptions === "string"
      ? { excludeMutationId: excludeOrOptions }
      : (excludeOrOptions ?? {});
  const candidates = existingMutations.filter((m) => {
    if (opts.excludeMutationId !== undefined && m.mutationId === opts.excludeMutationId) {
      return false;
    }
    if (opts.maxClientSeq !== undefined && m.clientSeq >= opts.maxClientSeq) {
      return false;
    }
    return true;
  });
  const deps = new Set<string>();

  switch (op.kind) {
    case "document.create":
      addSpaceDeps(deps, op.input.spaceId, candidates, true);
      break;
    case "document.patch_meta":
      addDocumentCreateDeps(deps, op.entityId, candidates);
      if (op.patch.spaceId !== undefined) {
        addSpaceDeps(deps, op.patch.spaceId, candidates, true);
      }
      break;
    case "document.update_content":
    case "document.trash":
    case "document.restore":
    case "markdown_task.patch":
      addDocumentCreateDeps(deps, op.entityId, candidates);
      break;
    case "outline.batch":
      addDocumentCreateDeps(deps, op.entityId, candidates);
      addOutlineMirrorAndTargetDocDeps(deps, op, candidates);
      break;
    case "highlight.create":
    case "highlight.patch":
    case "highlight.delete":
    case "highlight_comment.create":
    case "highlight_comment.delete":
    case "pdf_annotation.upsert":
    case "pdf_annotation.delete":
      addAnnotationAndHighlightDeps(deps, op, candidates);
      break;
    case "space.upsert":
    case "space.archive":
    case "space.delete":
    case "space_property_schema.upsert":
    case "saved_view.upsert":
      addTopologyAndViewDeps(deps, op, candidates);
      break;
    case "document_template.upsert":
    case "document_template.delete":
    case "saved_view.delete":
    case "daily.append":
    case "preferences.patch":
    case "tag.upsert_meta":
      break;
    case "attachment.bind_document":
      addDocumentCreateDeps(deps, op.documentId, candidates);
      break;
  }

  return [...deps];
}
