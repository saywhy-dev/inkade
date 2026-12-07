import type { OutlineNodeId } from "../ids.ts";
import type { OutlineNode } from "../types/index.ts";

export interface OutlineBreadcrumbItem {
  readonly id: OutlineNodeId | "__root__";
  readonly label: string;
}

export interface KeyboardEventLike {
  readonly key: string;
  readonly metaKey?: boolean | undefined;
  readonly ctrlKey?: boolean | undefined;
  readonly altKey?: boolean | undefined;
  readonly shiftKey?: boolean | undefined;
  readonly isComposing?: boolean | undefined;
  readonly keyCode?: number | undefined;
  readonly nativeEvent?: {
    readonly isComposing?: boolean | undefined;
    readonly keyCode?: number | undefined;
  } | undefined;
}

/**
 * Checks IME composition on both React synthetic events and underlying DOM/native events.
 * Prevents Enter / Backspace / Tab from firing outline mutations during CJK input.
 */
export function isImeComposing(event: KeyboardEventLike): boolean {
  return Boolean(
    event.isComposing ||
      event.keyCode === 229 ||
      event.nativeEvent?.isComposing ||
      event.nativeEvent?.keyCode === 229,
  );
}

/**
 * Compares fractional-indexing orderKeys using strict ASCII code-unit order.
 */
export function compareOrderKeys(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Builds a parent -> sorted active children map.
 */
export function buildOutlineChildrenMap(
  nodes: readonly OutlineNode[],
): Map<OutlineNodeId | null, OutlineNode[]> {
  const active = nodes.filter((n) => n.deletedAt === null);
  const activeIds = new Set(active.map((n) => n.id));
  const map = new Map<OutlineNodeId | null, OutlineNode[]>();

  for (const node of active) {
    const parentKey =
      node.parentNodeId !== null && activeIds.has(node.parentNodeId)
        ? node.parentNodeId
        : null;
    const list = map.get(parentKey);
    if (list) {
      list.push(node);
    } else {
      map.set(parentKey, [node]);
    }
  }

  for (const siblings of map.values()) {
    siblings.sort((a, b) => {
      const cmp = compareOrderKeys(a.orderKey, b.orderKey);
      return cmp !== 0 ? cmp : compareOrderKeys(a.id, b.id);
    });
  }

  return map;
}

/**
 * Computes hierarchical breadcrumbs from root down to `focusRootId`.
 */
export function getOutlineBreadcrumbs(
  nodes: readonly OutlineNode[],
  focusRootId: OutlineNodeId | null,
  rootLabel = "",
  untitledLabel = "",
): OutlineBreadcrumbItem[] {
  if (!focusRootId) {
    return [{ id: "__root__", label: rootLabel }];
  }

  const byId = new Map(
    nodes.filter((n) => n.deletedAt === null).map((n) => [n.id, n]),
  );
  const chain: OutlineBreadcrumbItem[] = [];
  const visited = new Set<OutlineNodeId>();
  let currentId: OutlineNodeId | null = focusRootId;

  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const node = byId.get(currentId);
    if (!node) break;
    const rawLabel = (node.contentText || node.contentMarkdown).trim();
    chain.unshift({
      id: node.id,
      label: rawLabel.length > 48 ? `${rawLabel.slice(0, 47)}…` : rawLabel || untitledLabel,
    });
    currentId = node.parentNodeId;
  }

  return [{ id: "__root__", label: rootLabel }, ...chain];
}

/**
 * Cycles todo state: normal (`null`) -> unchecked (`false`) -> checked (`true`) -> normal (`null`).
 */
export function cycleTodoState(checked: boolean | null): boolean | null {
  if (checked === null) return false;
  if (checked === false) return true;
  return null;
}

/**
 * Toggles an existing todo item's checked state without removing its todo type (`false` <-> `true`).
 * Preserves `null` if the node is not a todo.
 */
export function toggleTodoCheckedState(checked: boolean | null): boolean | null {
  if (checked === null) return null;
  return !checked;
}

/**
 * Detects an active `[[wikilink` trigger immediately before `cursorPos`.
 */
export function extractWikilinkTrigger(
  text: string,
  cursorPos: number,
): { readonly query: string; readonly startIndex: number } | null {
  const before = text.slice(0, Math.max(0, cursorPos));
  const lastOpen = before.lastIndexOf("[[");
  if (lastOpen < 0) return null;
  const afterOpen = before.slice(lastOpen + 2);
  if (afterOpen.includes("]]") || afterOpen.includes("\n")) return null;
  return { query: afterOpen, startIndex: lastOpen };
}

/**
 * Detects an active `/slash` command trigger at line start or after whitespace.
 */
export function extractSlashTrigger(
  text: string,
  cursorPos: number,
): { readonly query: string; readonly startIndex: number } | null {
  const before = text.slice(0, Math.max(0, cursorPos));
  const match = /(?:^|\s)\/([^\s/]*)$/.exec(before);
  if (!match) return null;
  const full = match[0];
  const slashOffset = full.indexOf("/");
  const startIndex = match.index + slashOffset;
  return { query: match[1] ?? "", startIndex };
}
