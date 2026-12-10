import {
  buildOutlineBatchOpsFromMarkdown,
  extractMarkdownTasks,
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

function taskMetadataSuffix(node: OutlineNode): string {
  const tokens: string[] = [];
  if (node.scheduledDate) tokens.push(`📅${node.scheduledDate}`);
  if (node.dueDate) tokens.push(`⏳${node.dueDate}`);
  if (node.priority && node.priority !== "none") tokens.push(`!${node.priority}`);
  if (node.recurrenceRule) tokens.push(`🔁${node.recurrenceRule}`);
  return tokens.length > 0 ? ` ${tokens.join(" ")}` : "";
}

/**
 * Export-only outline renderer that appends canonical Markdown task metadata tokens so a ZIP
 * round-trip can restore scheduling/priority/recurrence in addition to hierarchy and checked state.
 */
export function buildOutlineDocumentMarkdownForExport(
  bodyMarkdown: string,
  outlineNodes: readonly OutlineNode[] | undefined,
  options?: Parameters<typeof renderOutlineNodesToMarkdown>[1],
): string {
  const cleanBody = bodyMarkdown.trim();
  const activeNodes = (outlineNodes ?? []).filter((node) => node.deletedAt === null);
  if (activeNodes.length === 0) return cleanBody;

  const childrenMap = new Map<OutlineNode["parentNodeId"], OutlineNode[]>();
  for (const node of activeNodes) {
    const key = node.parentNodeId;
    const list = childrenMap.get(key);
    if (list) list.push(node);
    else childrenMap.set(key, [node]);
  }
  for (const list of childrenMap.values()) {
    list.sort((a, b) =>
      a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : a.id.localeCompare(b.id),
    );
  }

  const lines: string[] = [];
  const visited = new Set<OutlineNode["id"]>();
  const notePrefix = options?.notePrefix ?? "> ";
  const walk = (parentId: OutlineNode["parentNodeId"], depth: number): void => {
    for (const node of childrenMap.get(parentId) ?? []) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      const indent = "  ".repeat(depth);
      const bullet = node.checked === null ? "-" : node.checked ? "- [x]" : "- [ ]";
      lines.push(`${indent}${bullet} ${node.contentMarkdown.trimEnd()}${taskMetadataSuffix(node)}`);
      if (node.noteMarkdown?.trim()) {
        const noteIndent = "  ".repeat(depth + 1);
        for (const noteLine of node.noteMarkdown.trimEnd().split(/\r?\n/)) {
          lines.push(`${noteIndent}${notePrefix}${noteLine}`);
        }
      }
      walk(node.id, depth + 1);
    }
  };
  walk(options?.rootParentId ?? null, 0);

  const outlineMd = lines.join("\n");
  return cleanBody && outlineMd ? `${cleanBody}\n\n${outlineMd}` : cleanBody || outlineMd;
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

/** Imported outline ops additionally restore task metadata encoded by the export renderer. */
export function buildImportedOutlineCreateOps(
  documentId: DocumentId,
  markdown: string,
  actorType: "human" | "agent",
  actorId: UserId | ApiTokenId,
): OutlineBatchOperation[] {
  return buildTemplateOutlineCreateOps(documentId, markdown, actorType, actorId).map((op) => {
    // A plain bullet is not a task: rewriting it through the task parser turns it into `checked: false`
    // and strips its inline Markdown. Only real `- [ ]` / `- [x]` lines carry task metadata.
    if (op.op !== "create" || op.checked === null) return op;
    const syntheticTaskLine = `- [${op.checked ? "x" : " "}] ${op.contentMarkdown}`;
    const task = extractMarkdownTasks(syntheticTaskLine)[0];
    if (!task) return op;
    return {
      ...op,
      // Keep the original Markdown body (bold, code, wikilinks); `title` is a plain-text projection.
      contentMarkdown: task.bodyMarkdown.trim() || op.contentMarkdown,
      checked: op.checked ?? task.completed,
      ...(task.scheduledDate ? { scheduledDate: task.scheduledDate } : {}),
      ...(task.dueDate ? { dueDate: task.dueDate } : {}),
      ...(task.priority && task.priority !== "none" ? { priority: task.priority } : {}),
      ...(task.recurrenceRule ? { recurrenceRule: task.recurrenceRule } : {}),
      ...(task.durationMin !== null ? { durationMin: task.durationMin } : {}),
    };
  });
}
