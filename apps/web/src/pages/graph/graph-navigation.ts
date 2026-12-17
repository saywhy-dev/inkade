import { asDocumentId, asTaskId, type WorkspaceGraphNode } from "@inkade/core";

type GraphPrimaryNodeTarget =
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "task"; readonly taskId: ReturnType<typeof asTaskId> }
  | { readonly kind: "document"; readonly documentId: ReturnType<typeof asDocumentId> };

/** Resolves the primary route for a graph node; task nodes must deep-link by stable taskId. */
export function resolveGraphPrimaryNodeTarget(
  node: WorkspaceGraphNode,
): GraphPrimaryNodeTarget | null {
  if (node.entityType === "project") return { kind: "project", projectId: node.id };
  if (node.entityType === "task") return { kind: "task", taskId: asTaskId(node.id) };
  if (node.entityType === "document") {
    return { kind: "document", documentId: asDocumentId(node.id) };
  }
  return null;
}
