import {
  buildOutlineBatchOpsFromMarkdown,
  parseIndentedMarkdownToOutlineEntries,
  renderOutlineNodesToMarkdown,
  type ApiTokenId,
  type DocumentId,
  type HumanAgentActorType,
  type OutlineBatchOperation,
  type OutlineNode,
  type ParsedMarkdownOutlineEntry,
  type UserId,
} from "@inkade/core";

const OUTLINE_COLLAPSED_TOKEN_RE = /\s*<!--\s*inkade:collapsed\s*-->/gi;

interface ImportedOutlineEntry {
  readonly contentMarkdown: string;
  readonly checked: boolean | null;
  readonly noteMarkdown: string | undefined;
  readonly children: readonly ImportedOutlineEntry[];
}

interface ImportedOutlineMetadata {
  readonly contentMarkdown: string;
  readonly collapsed: boolean;
}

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

function outlineCollapsedSuffix(node: OutlineNode): string {
  return node.collapsed ? " <!-- inkade:collapsed -->" : "";
}

/**
 * Export-only outline renderer that preserves node hierarchy, notes, checked state, and collapsed
 * markers for Markdown ZIP round-trips without emitting legacy task emoji tokens.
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
      lines.push(`${indent}${bullet} ${node.contentMarkdown.trimEnd()}${outlineCollapsedSuffix(node)}`);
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
  actorType: HumanAgentActorType,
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

function noteFromEntry(entry: ParsedMarkdownOutlineEntry): string | null {
  if (entry.checked !== null) return null;
  const match = /^>\s?(.*)$/.exec(entry.contentMarkdown.trimStart());
  return match ? (match[1] ?? "").trimEnd() : null;
}

/** Reattaches exported indented blockquote note lines to the bullet directly above them. */
function withImportedNotes(
  entries: readonly ParsedMarkdownOutlineEntry[],
): readonly ImportedOutlineEntry[] {
  return entries.map((entry) => {
    const noteLines: string[] = [];
    const children: ParsedMarkdownOutlineEntry[] = [];
    for (const child of entry.children) {
      const note = noteFromEntry(child);
      if (note !== null) noteLines.push(note);
      else children.push(child);
    }
    return {
      contentMarkdown: entry.contentMarkdown,
      checked: entry.checked,
      noteMarkdown: noteLines.length > 0 ? noteLines.join("\n") : undefined,
      children: withImportedNotes(children),
    };
  });
}

function parseImportedMetadata(contentMarkdown: string): ImportedOutlineMetadata {
  let collapsed = false;
  const cleanContent = contentMarkdown
    .trim()
    .replace(OUTLINE_COLLAPSED_TOKEN_RE, () => {
      collapsed = true;
      return "";
    })
    .trim();

  return {
    contentMarkdown: cleanContent,
    collapsed,
  };
}

/** Imported outline ops preserve pure outline hierarchy, checked state, notes, and collapsed flags. */
export function buildImportedOutlineCreateOps(
  documentId: DocumentId,
  markdown: string,
  actorType: HumanAgentActorType,
  actorId: UserId | ApiTokenId,
): OutlineBatchOperation[] {
  const entries = withImportedNotes(parseIndentedMarkdownToOutlineEntries(markdown));
  const ops: OutlineBatchOperation[] = [];
  let nextIndex = 0;

  const visit = (
    siblings: readonly ImportedOutlineEntry[],
    parentRef: string | null,
    initialAfterRef: string | null,
  ): void => {
    let prevSiblingRef = initialAfterRef;
    for (const entry of siblings) {
      const tempId = `imp_nod_${nextIndex++}`;
      const metadata = parseImportedMetadata(entry.contentMarkdown);
      ops.push({
        op: "create",
        tempId,
        documentId,
        parentNodeId: parentRef,
        ...(prevSiblingRef !== null ? { afterNodeId: prevSiblingRef } : {}),
        contentMarkdown: metadata.contentMarkdown,
        checked: entry.checked,
        collapsed: metadata.collapsed,
        authorType: actorType,
        authorId: actorId,
        ...(entry.noteMarkdown ? { noteMarkdown: entry.noteMarkdown } : {}),
      });
      prevSiblingRef = tempId;
      visit(entry.children, tempId, null);
    }
  };
  visit(entries, null, null);
  return ops;
}
