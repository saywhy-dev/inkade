import {
  buildOutlineBatchOpsFromMarkdown,
  extractMarkdownTasks,
  formatScheduledStartMin,
  parseIndentedMarkdownToOutlineEntries,
  renderOutlineNodesToMarkdown,
  TASK_SCHEDULE_SLOTS,
  type ApiTokenId,
  type DocumentId,
  type OutlineBatchOperation,
  type OutlineNode,
  type ParsedMarkdownOutlineEntry,
  type TaskPriority,
  type TaskScheduleSlot,
  type UserId,
} from "@inkade/core";

const OUTLINE_COLLAPSED_TOKEN_RE = /\s*<!--\s*inkade:collapsed\s*-->/gi;
const OUTLINE_SCHEDULED_SLOT_TOKEN_RE =
  /\s*<!--\s*inkade:scheduled-slot:([a-z]+)\s*-->/gi;

interface ImportedOutlineEntry {
  readonly contentMarkdown: string;
  readonly checked: boolean | null;
  readonly noteMarkdown: string | undefined;
  readonly children: readonly ImportedOutlineEntry[];
}

interface ImportedOutlineMetadata {
  readonly contentMarkdown: string;
  readonly collapsed: boolean;
  readonly priority: TaskPriority | null;
  readonly scheduledDate: string | null;
  readonly scheduledSlot: TaskScheduleSlot | null;
  readonly scheduledStartMin: number | null;
  readonly dueDate: string | null;
  readonly durationMin: number | null;
  readonly recurrenceRule: string | null;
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

function taskMetadataSuffix(node: OutlineNode): string {
  const tokens: string[] = [];
  if (node.scheduledDate) tokens.push(`📅${node.scheduledDate}`);
  if (node.dueDate) tokens.push(`⏳${node.dueDate}`);
  if (node.priority && node.priority !== "none") tokens.push(`!${node.priority}`);
  if (node.recurrenceRule) tokens.push(`🔁${node.recurrenceRule}`);
  if (node.scheduledStartMin !== undefined && node.scheduledStartMin !== null) {
    tokens.push(`⏰${formatScheduledStartMin(node.scheduledStartMin)}`);
  }
  if (node.durationMin !== undefined && node.durationMin !== null && node.durationMin > 0) {
    tokens.push(`~${node.durationMin}m`);
  }
  if (node.collapsed) tokens.push("<!-- inkade:collapsed -->");
  if (node.scheduledSlot) {
    tokens.push(`<!-- inkade:scheduled-slot:${node.scheduledSlot} -->`);
  }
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

function parseImportedMetadata(
  contentMarkdown: string,
  checked: boolean | null,
): ImportedOutlineMetadata {
  let cleanContent = contentMarkdown.trim();
  let collapsed = false;
  let scheduledSlot: TaskScheduleSlot | null = null;

  cleanContent = cleanContent.replace(OUTLINE_COLLAPSED_TOKEN_RE, () => {
    collapsed = true;
    return "";
  });
  cleanContent = cleanContent.replace(OUTLINE_SCHEDULED_SLOT_TOKEN_RE, (_token, rawSlot: string) => {
    const slot = rawSlot.trim().toLowerCase();
    if (TASK_SCHEDULE_SLOTS.includes(slot as TaskScheduleSlot)) {
      scheduledSlot = slot as TaskScheduleSlot;
    }
    return "";
  });
  cleanContent = cleanContent.trim();

  // Parse metadata from a synthetic task line for every bullet, but keep the original checked
  // state (including `null` for a plain bullet) and Markdown body from the outline parser.
  const task = extractMarkdownTasks(
    `- [${checked === true ? "x" : " "}] ${cleanContent}`,
  )[0];
  const bodyMarkdown = task?.bodyMarkdown.trim() || cleanContent;

  return {
    contentMarkdown: bodyMarkdown,
    collapsed,
    priority: task?.priority ?? null,
    scheduledDate: task?.scheduledDate ?? null,
    scheduledSlot: scheduledSlot ?? task?.scheduledSlot ?? null,
    scheduledStartMin: task?.scheduledStartMin ?? null,
    dueDate: task?.dueDate ?? null,
    durationMin: task?.durationMin ?? null,
    recurrenceRule: task?.recurrenceRule ?? null,
  };
}

/** Imported outline ops additionally restore all task metadata encoded by the export renderer. */
export function buildImportedOutlineCreateOps(
  documentId: DocumentId,
  markdown: string,
  actorType: "human" | "agent",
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
      const metadata = parseImportedMetadata(entry.contentMarkdown, entry.checked);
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
        ...(metadata.priority && metadata.priority !== "none"
          ? { priority: metadata.priority }
          : {}),
        ...(metadata.scheduledDate ? { scheduledDate: metadata.scheduledDate } : {}),
        ...(metadata.scheduledSlot ? { scheduledSlot: metadata.scheduledSlot } : {}),
        ...(metadata.scheduledStartMin !== null
          ? { scheduledStartMin: metadata.scheduledStartMin }
          : {}),
        ...(metadata.dueDate ? { dueDate: metadata.dueDate } : {}),
        ...(metadata.durationMin !== null ? { durationMin: metadata.durationMin } : {}),
        ...(metadata.recurrenceRule ? { recurrenceRule: metadata.recurrenceRule } : {}),
      });
      prevSiblingRef = tempId;
      visit(entry.children, tempId, null);
    }
  };
  visit(entries, null, null);
  return ops;
}
