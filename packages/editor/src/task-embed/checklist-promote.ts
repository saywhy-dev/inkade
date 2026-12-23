import type { TaskEmbedDisplayMode } from "@inkade/core";
import { ID_PREFIXES, isPrefixedId } from "@inkade/core/pure";
import { Fragment, type Node as PmNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import type {
  PromoteChecklistToTaskHandler,
  PromotedTaskEmbedResult,
} from "../core/task-embed-types.ts";

export type { PromoteChecklistToTaskHandler, PromotedTaskEmbedResult };

export interface ActiveChecklistItemInfo {
  readonly pos: number;
  readonly node: PmNode;
  readonly listPos: number;
  readonly listNode: PmNode;
  readonly itemIndex: number;
  readonly title: string;
  readonly checked: boolean;
}

export type PromoteChecklistItemOutcome =
  | {
      readonly promoted: true;
      readonly taskId: string;
      readonly title: string;
      readonly display: TaskEmbedDisplayMode;
    }
  | {
      readonly promoted: false;
      readonly reason:
        | "no_checklist_item"
        | "empty_title"
        | "callback_cancelled"
        | "invalid_task_id"
        | "schema_missing_node"
        | "editor_destroyed";
    };

function extractChecklistItemTitle(taskItemNode: PmNode): string {
  const firstChild = taskItemNode.childCount > 0 ? taskItemNode.child(0) : null;
  if (firstChild && firstChild.isTextblock) {
    const firstText = firstChild.textContent.trim();
    if (firstText) return firstText;
  }
  return taskItemNode.textContent.trim();
}

function sliceChildren(node: PmNode, fromIndex: number, toIndex: number): PmNode[] {
  const items: PmNode[] = [];
  for (let i = fromIndex; i < toIndex; i += 1) {
    items.push(node.child(i));
  }
  return items;
}

/**
 * Locates the TipTap `taskItem` and enclosing `taskList` at `explicitPos` (or current selection).
 */
export function findActiveChecklistItem(
  editor: Editor | null,
  explicitPos?: number,
): ActiveChecklistItemInfo | null {
  if (!editor || editor.isDestroyed) return null;
  const { doc, selection } = editor.state;
  const rawPos = explicitPos ?? selection.from;
  const safePos = Math.max(0, Math.min(rawPos, doc.content.size));
  const $pos = doc.resolve(safePos);

  for (let depth = $pos.depth; depth >= 1; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type.name !== "taskItem") continue;
    const listDepth = depth - 1;
    if (listDepth < 0) return null;
    const listNode = $pos.node(listDepth);
    if (listNode.type.name !== "taskList") return null;

    return {
      pos: $pos.before(depth),
      node,
      listPos: $pos.before(listDepth),
      listNode,
      itemIndex: $pos.index(listDepth),
      title: extractChecklistItemTitle(node),
      checked: Boolean(node.attrs?.checked),
    };
  }

  // Fallback when explicitPos points directly to the start of a taskItem node
  if (explicitPos !== undefined) {
    const directNode = doc.nodeAt(safePos);
    if (directNode && directNode.type.name === "taskItem") {
      const $inside = doc.resolve(Math.min(safePos + 1, doc.content.size));
      return findActiveChecklistItem(editor, $inside.pos);
    }
  }

  return null;
}

/**
 * Replaces a single `taskItem` inside a `taskList` with an `inkadeTask` embed node,
 * splitting any remaining checklist items cleanly before/after the embed block.
 */
export function replaceChecklistItemWithTaskEmbed(
  editor: Editor,
  info: ActiveChecklistItemInfo,
  target: PromotedTaskEmbedResult,
): boolean {
  if (editor.isDestroyed) return false;
  const normalizedId = target.id.trim();
  if (!isPrefixedId(ID_PREFIXES.task, normalizedId)) return false;
  const { state, view } = editor;
  const taskNodeType = state.schema.nodes.inkadeTask;
  const taskListType = info.listNode.type;
  if (!taskNodeType) return false;

  const title = (target.title ?? info.title).trim() || info.title;
  const display: TaskEmbedDisplayMode = target.display ?? "card";
  const taskEmbedNode = taskNodeType.create({
    taskId: normalizedId,
    title,
    display,
    rawBody: "",
  });

  const replacements: PmNode[] = [];
  if (info.itemIndex > 0) {
    replacements.push(
      taskListType.create(
        info.listNode.attrs,
        sliceChildren(info.listNode, 0, info.itemIndex),
      ),
    );
  }
  replacements.push(taskEmbedNode);
  if (info.itemIndex + 1 < info.listNode.childCount) {
    replacements.push(
      taskListType.create(
        info.listNode.attrs,
        sliceChildren(info.listNode, info.itemIndex + 1, info.listNode.childCount),
      ),
    );
  }

  const listEnd = info.listPos + info.listNode.nodeSize;
  const tr = state.tr.replaceWith(info.listPos, listEnd, Fragment.fromArray(replacements));
  const afterOffset = replacements[0] === taskEmbedNode ? 0 : (replacements[0]?.nodeSize ?? 0);
  const caretPos = Math.min(tr.doc.content.size, info.listPos + afterOffset + taskEmbedNode.nodeSize);
  tr.setSelection(TextSelection.near(tr.doc.resolve(caretPos)));
  view.dispatch(tr.scrollIntoView());
  return true;
}

/**
 * Extracts text from the active TipTap `taskItem`, invokes `onPromoteChecklistToTask(title)`
 * so the host can atomically create the formal Task + EntityLink, and replaces the
 * checklist item with an `inkadeTask` fenced block.
 */
export async function promoteChecklistItemToTask(
  editor: Editor | null,
  onPromoteChecklistToTask: PromoteChecklistToTaskHandler,
  options?: {
    readonly pos?: number | undefined;
    readonly display?: TaskEmbedDisplayMode | undefined;
  },
): Promise<PromoteChecklistItemOutcome> {
  if (!editor || editor.isDestroyed) {
    return { promoted: false, reason: "editor_destroyed" };
  }

  const initialInfo = findActiveChecklistItem(editor, options?.pos);
  if (!initialInfo) {
    return { promoted: false, reason: "no_checklist_item" };
  }
  if (!initialInfo.title) {
    return { promoted: false, reason: "empty_title" };
  }
  if (!editor.state.schema.nodes.inkadeTask) {
    return { promoted: false, reason: "schema_missing_node" };
  }

  const created = await onPromoteChecklistToTask(initialInfo.title, {
    checked: initialInfo.checked,
  });
  if (!created) {
    return { promoted: false, reason: "callback_cancelled" };
  }
  const createdId = created.id.trim();
  if (!isPrefixedId(ID_PREFIXES.task, createdId)) {
    return { promoted: false, reason: "invalid_task_id" };
  }
  if (editor.isDestroyed) {
    return { promoted: false, reason: "editor_destroyed" };
  }

  const liveInfo = findActiveChecklistItem(editor, options?.pos) ?? initialInfo;
  const resolvedDisplay: TaskEmbedDisplayMode = created.display ?? options?.display ?? "card";
  const replaced = replaceChecklistItemWithTaskEmbed(editor, liveInfo, {
    id: createdId,
    title: created.title ?? initialInfo.title,
    display: resolvedDisplay,
  });
  if (!replaced) {
    return { promoted: false, reason: "schema_missing_node" };
  }

  return {
    promoted: true,
    taskId: createdId,
    title: (created.title ?? initialInfo.title).trim(),
    display: resolvedDisplay,
  };
}
