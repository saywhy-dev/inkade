import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  selectionAnchorSchema,
  type AdeThreadBinding,
  type DocumentId,
  type DocumentSummary,
  type EntityRef,
  type OutlineNodeId,
  type SelectionAnchor,
  type ThreadConflictItem,
} from "@inkade/core";
import type { AppNavigationAdapter } from "../shell/navigation.ts";

export function getBindingDocumentId(binding: Pick<AdeThreadBinding, "target">): DocumentId | null {
  return binding.target.entityType === "document" ? asDocumentId(binding.target.entityId) : null;
}

export function getConflictDocumentId(
  conflict: Pick<ThreadConflictItem, "target">,
): DocumentId | null {
  return conflict.target.entityType === "document" ? asDocumentId(conflict.target.entityId) : null;
}

export function getBindingAnchorNodeId(binding: Pick<AdeThreadBinding, "anchor">): OutlineNodeId | null {
  const raw = binding.anchor?.["nodeId"];
  return typeof raw === "string" && raw.trim().length > 0 ? asOutlineNodeId(raw) : null;
}

export function getBindingAnchorSelection(
  binding: Pick<AdeThreadBinding, "anchor">,
): SelectionAnchor | null {
  if (!binding.anchor) return null;
  const direct = selectionAnchorSchema.safeParse(binding.anchor);
  if (direct.success) return direct.data;
  const nested = binding.anchor["selectionAnchor"];
  if (nested && typeof nested === "object") {
    const parsed = selectionAnchorSchema.safeParse(nested);
    if (parsed.success) return parsed.data;
  }
  return null;
}

export function resolveBindingTargetDoc(
  binding: Pick<AdeThreadBinding, "target">,
  docsById: ReadonlyMap<DocumentId, DocumentSummary>,
): DocumentSummary | undefined {
  const docId = getBindingDocumentId(binding);
  return docId ? docsById.get(docId) : undefined;
}

export function resolveBindingTargetTitle(
  binding: Pick<AdeThreadBinding, "target" | "targetTitle">,
  docsById?: ReadonlyMap<DocumentId, DocumentSummary>,
): string | undefined {
  const doc = docsById ? resolveBindingTargetDoc(binding, docsById) : undefined;
  return doc?.title ?? binding.targetTitle ?? undefined;
}

export function navigateToEntityRef(
  target: EntityRef,
  navigation: Pick<AppNavigationAdapter, "openDocument" | "openProject" | "openTasks">,
): void {
  if (target.entityType === "document") {
    navigation.openDocument(asDocumentId(target.entityId));
  } else if (target.entityType === "project") {
    navigation.openProject(asProjectId(target.entityId));
  } else if (target.entityType === "task") {
    navigation.openTasks();
  }
}
