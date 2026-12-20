import { asDocumentId, asTaskId, CORE_ENTITY_TYPES, type WorkspaceGraphNode } from "@inkade/core";

type GraphPrimaryNodeTarget =
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "task"; readonly taskId: ReturnType<typeof asTaskId> }
  | { readonly kind: "document"; readonly documentId: ReturnType<typeof asDocumentId> };

/** Resolves the primary route for a graph node; task nodes must deep-link by stable taskId. */
export function resolveGraphPrimaryNodeTarget(
  node: WorkspaceGraphNode,
): GraphPrimaryNodeTarget | null {
  if (node.entityType === CORE_ENTITY_TYPES.byKey.Project) return { kind: "project", projectId: node.id };
  if (node.entityType === CORE_ENTITY_TYPES.byKey.Task) return { kind: "task", taskId: asTaskId(node.id) };
  if (node.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    return { kind: "document", documentId: asDocumentId(node.id) };
  }
  return null;
}
