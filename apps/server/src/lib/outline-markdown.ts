import {
  buildOutlineBatchOpsFromMarkdown,
  renderOutlineNodesToMarkdown,
  type ApiTokenId,
  type DocumentId,
  type OutlineBatchOperation,
  type OutlineNode,
  type UserId,
} from "@inkade/core";

/**
 * Joins an outline document's optional prose intro with serialized Markdown list lines from
 * `renderOutlineNodesToMarkdown`.
 */
export function buildOutlineDocumentMarkdown(
  bodyMarkdown: string,
  outlineNodes: readonly OutlineNode[] | undefined,
  options?: Parameters<typeof renderOutlineNodesToMarkdown>[1],
): string {
  const cleanBody = bodyMarkdown.trim();
  if (!outlineNodes || outlineNodes.length === 0) {
    return cleanBody;
  }
  const outlineMd = renderOutlineNodesToMarkdown(outlineNodes, options);
  if (!outlineMd) {
    return cleanBody;
  }
  return cleanBody ? `${cleanBody}\n\n${outlineMd}` : outlineMd;
}

/**
 * Converts rendered Markdown list/checklist lines into `OutlineBatchOperation[]` items using
 * `@inkade/core`'s canonical parser (`buildOutlineBatchOpsFromMarkdown`).
 */
export function buildTemplateOutlineCreateOps(
  documentId: DocumentId,
  markdown: string,
  actorType: "human" | "agent",
  actorId: UserId | ApiTokenId,
): OutlineBatchOperation[] {
  return buildOutlineBatchOpsFromMarkdown(markdown, { tempIdPrefix: "tpl_nod_" }).map((op) => {
    if (op.op !== "create") return op;
    return {
      ...op,
      documentId,
      checked: op.checked ?? null,
      collapsed: false,
      authorType: actorType,
      authorId: actorId,
    };
  });
}
