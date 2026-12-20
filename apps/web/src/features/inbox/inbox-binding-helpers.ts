import {
  ADE_THREAD_STATUSES,
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asTaskId,
  CORE_ENTITY_TYPES,
  selectionAnchorSchema,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type DocumentId,
  type DocumentSummary,
  type OutlineNodeId,
  type SelectionAnchor,
  type ThreadConflictItem,
} from "@inkade/core";
import type { AppNavigationAdapter } from "../shell/navigation.ts";

export function getBindingDocumentId(binding: Pick<AdeThreadBinding, "target">): DocumentId | null {
  return binding.target.entityType === CORE_ENTITY_TYPES.byKey.Document ? asDocumentId(binding.target.entityId) : null;
}

export function getConflictDocumentId(
  conflict: Pick<ThreadConflictItem, "target">,
): DocumentId | null {
  return conflict.target.entityType === CORE_ENTITY_TYPES.byKey.Document ? asDocumentId(conflict.target.entityId) : null;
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

export interface InboxDocumentOpenOptions
  extends NonNullable<Parameters<AppNavigationAdapter["openDocument"]>[1]> {
  readonly reviewDiff?: boolean | undefined;
}

export function resolveBindingDocumentOpenOptions(
  binding: Pick<AdeThreadBinding, "anchor">,
  extra?: InboxDocumentOpenOptions,
): InboxDocumentOpenOptions | undefined {
  const nodeId = getBindingAnchorNodeId(binding) ?? undefined;
  const heading = getBindingAnchorSelection(binding)?.headingSlug?.trim() || undefined;
  const merged: InboxDocumentOpenOptions = {
    ...(nodeId ? { nodeId } : {}),
    ...(heading ? { heading } : {}),
    ...extra,
  };
  return merged.nodeId ||
    merged.heading ||
    merged.comment ||
    merged.page ||
    merged.annotation ||
    merged.reviewDiff ||
    merged.replace ||
    merged.mode
    ? merged
    : undefined;
}

export function resolveConflictDocumentOpenOptions(
  conflict: Pick<ThreadConflictItem, "nodeId" | "bindings">,
  extra?: InboxDocumentOpenOptions,
): InboxDocumentOpenOptions | undefined {
  const firstAnchored = conflict.bindings.find(
    (b) => getBindingAnchorNodeId(b) || getBindingAnchorSelection(b)?.headingSlug,
  );
  const bindingAnchor = firstAnchored
    ? resolveBindingDocumentOpenOptions(firstAnchored, extra)
    : undefined;
  const nodeId = conflict.nodeId ?? bindingAnchor?.nodeId;
  const merged: InboxDocumentOpenOptions = {
    ...bindingAnchor,
    ...(nodeId ? { nodeId } : {}),
    ...extra,
  };
  return merged.nodeId ||
    merged.heading ||
    merged.comment ||
    merged.page ||
    merged.annotation ||
    merged.reviewDiff ||
    merged.replace ||
    merged.mode
    ? merged
    : undefined;
}

export function openInboxDocument(
  navigation: Pick<AppNavigationAdapter, "openDocument">,
  docId: DocumentId,
  options?: InboxDocumentOpenOptions,
): void {
  navigation.openDocument(docId, options);
}

export function hasNavigableInboxEntityTarget(target: AdeThreadBinding["target"]): boolean {
  return (
    target.entityType === CORE_ENTITY_TYPES.byKey.Document ||
    target.entityType === CORE_ENTITY_TYPES.byKey.Project ||
    target.entityType === CORE_ENTITY_TYPES.byKey.Task
  );
}

export function openInboxEntityTarget(
  navigation: Pick<AppNavigationAdapter, "openDocument" | "openProject" | "openTasks">,
  target: AdeThreadBinding["target"],
  docOptions?: InboxDocumentOpenOptions,
): void {
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    openInboxDocument(navigation, asDocumentId(target.entityId), docOptions);
    return;
  }
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Project) {
    navigation.openProject(asProjectId(target.entityId));
    return;
  }
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    navigation.openTasks({ taskId: asTaskId(target.entityId) });
  }
}

export function isActiveThreadStatus(status: AdeThreadStatus): boolean {
  return status === ADE_THREAD_STATUSES.byKey.Queued || status === ADE_THREAD_STATUSES.byKey.Running || status === ADE_THREAD_STATUSES.byKey.WaitingInput;
}

export function resolveBindingTargetTitle(
  binding: Pick<AdeThreadBinding, "target" | "targetTitle">,
  docsById?: ReadonlyMap<DocumentId, DocumentSummary>,
): string | undefined {
  const doc = docsById ? resolveBindingTargetDoc(binding, docsById) : undefined;
  return doc?.title ?? binding.targetTitle ?? undefined;
}

