import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { getOutlineItemAttrs, type OutlineItemAttrs } from "../outline-schema.ts";
import {
  appendNoteStructureDecorations,
  appendTextNodeDecorations,
} from "./outline-inline-rules.ts";
import { findEnclosingOutlineItem, PM_TX_META, type EnclosingItemInfo } from "./pm-helpers.ts";

export const outlineDecoPluginKey = new PluginKey<OutlineDecoPluginState>(
  "inkadeOutlineDecorations",
);

export interface OutlineDecoPluginState {
  readonly decoSet: DecorationSet;
  readonly activeItemPos: number | null;
  readonly highlightedNodeId: string | null | undefined;
  readonly emptyLineHint: string | null;
}

export interface OutlineLivePreviewPluginOptions {
  readonly metaSlots: Map<string, HTMLElement>;
  readonly needsMetaSlot: (attrs: OutlineItemAttrs) => boolean;
  readonly getHighlightedNodeId: () => string | null | undefined;
  readonly getEmptyLineHint: () => string | null;
}

function getItemHeaderEnd(item: PMNode, itemPos: number): number {
  const para = item.child(0);
  let end = itemPos + 1 + para.nodeSize;
  if (item.childCount > 1 && item.child(1).type.name === "outlineNote") {
    end += item.child(1).nodeSize;
  }
  return end;
}

function isItemOwnDecoration(
  d: Decoration,
  itemPos: number,
  itemNodeSize: number,
  headerEnd: number,
): boolean {
  if (d.from === itemPos && d.to === itemPos + itemNodeSize) {
    return true;
  }
  return d.from >= itemPos + 1 && d.to <= headerEnd && !(d.from === headerEnd && d.to > headerEnd);
}

function collectItemOwnDecorations(
  item: PMNode,
  itemPos: number,
  selFrom: number,
  selTo: number,
  activeEnclosing: EnclosingItemInfo | null,
  metaSlots: Map<string, HTMLElement>,
  needsMetaSlot: (attrs: OutlineItemAttrs) => boolean,
  highlightedNodeId: string | null | undefined,
  emptyLineHint: string | null,
  out: Decoration[],
): void {
  if (activeEnclosing && activeEnclosing.itemPos === itemPos) {
    out.push(
      Decoration.node(itemPos, itemPos + item.nodeSize, {
        "data-focused": "true",
      }),
    );
    if (
      emptyLineHint &&
      selFrom === selTo &&
      !activeEnclosing.isNote &&
      activeEnclosing.textNode.type.name === "outlineParagraph" &&
      activeEnclosing.textNode.textContent.length === 0
    ) {
      out.push(
        Decoration.node(
          activeEnclosing.textPos,
          activeEnclosing.textPos + activeEnclosing.textNode.nodeSize,
          { "data-empty-hint": emptyLineHint },
        ),
      );
    }
  }

  const attrs = getOutlineItemAttrs(item.attrs);
  const keyId = attrs.nodeId;

  if (highlightedNodeId && keyId === highlightedNodeId) {
    out.push(
      Decoration.node(itemPos, itemPos + item.nodeSize, {
        class:
          "rounded-lg bg-brand-subtle/35 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--primary)_48%,transparent)]",
      }),
    );
  }

  const para = item.child(0);
  const afterParaPos = itemPos + 1 + para.nodeSize;

  if (keyId && needsMetaSlot(attrs)) {
    out.push(
      Decoration.widget(
        afterParaPos,
        () => {
          let host = metaSlots.get(keyId);
          if (!host) {
            host = document.createElement("div");
            host.className = "inkade-pm-meta-host";
            metaSlots.set(keyId, host);
          }
          return host;
        },
        { side: -1, key: `meta:${keyId}` },
      ),
    );
  }

  appendTextNodeDecorations(para, itemPos + 1, selFrom, selTo, out);

  if (item.childCount > 1 && item.child(1).type.name === "outlineNote") {
    appendNoteStructureDecorations(item.child(1), afterParaPos, out);
    appendTextNodeDecorations(item.child(1), afterParaPos, selFrom, selTo, out);
  }
}

export function buildLivePreviewDecorations(
  doc: PMNode,
  selFrom: number,
  selTo: number,
  metaSlots: Map<string, HTMLElement>,
  needsMetaSlot: (attrs: OutlineItemAttrs) => boolean,
  highlightedNodeId: string | null | undefined,
  emptyLineHint: string | null,
): DecorationSet {
  const decorations: Decoration[] = [];
  const activeEnclosing =
    selFrom >= 0 && selFrom <= doc.content.size
      ? findEnclosingOutlineItem(doc.resolve(selFrom))
      : null;

  doc.descendants((node, pos) => {
    if (node.type.name === "outlineItem") {
      collectItemOwnDecorations(
        node,
        pos,
        selFrom,
        selTo,
        activeEnclosing,
        metaSlots,
        needsMetaSlot,
        highlightedNodeId,
        emptyLineHint,
        decorations,
      );
      return true;
    }
    return false;
  });

  return DecorationSet.create(doc, decorations);
}

function collectTouchedRanges(
  tr: Transaction,
  docSize: number,
): Array<readonly [number, number]> {
  const ranges: Array<readonly [number, number]> = [];
  const maps = tr.mapping.maps;
  for (let i = 0; i < maps.length; i += 1) {
    const stepMap = maps[i]!;
    const restMapping = tr.mapping.slice(i + 1);
    stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      const from = Math.max(0, Math.min(docSize, restMapping.map(newStart, -1)));
      const to = Math.max(from, Math.min(docSize, restMapping.map(newEnd, 1)));
      ranges.push([from, to]);
    });
  }
  return ranges;
}

/**
 * Incremental ProseMirror decoration plugin for Inkade's recursive outliner.
 * Maps unchanged subtrees via `DecorationSet.map` and recomputes only touched or
 * focus-changed `outlineItem` headers, keeping 300-node keystroke updates O(1).
 */
export function createOutlineLivePreviewPlugin(
  options: OutlineLivePreviewPluginOptions,
): Plugin<OutlineDecoPluginState> {
  return new Plugin<OutlineDecoPluginState>({
    key: outlineDecoPluginKey,
    state: {
      init(_config, state: EditorState): OutlineDecoPluginState {
        const highlightedNodeId = options.getHighlightedNodeId();
        const emptyLineHint = options.getEmptyLineHint();
        const activeEnclosing =
          state.selection.from >= 0 && state.selection.from <= state.doc.content.size
            ? findEnclosingOutlineItem(state.doc.resolve(state.selection.from))
            : null;
        return {
          decoSet: buildLivePreviewDecorations(
            state.doc,
            state.selection.from,
            state.selection.to,
            options.metaSlots,
            options.needsMetaSlot,
            highlightedNodeId,
            emptyLineHint,
          ),
          activeItemPos: activeEnclosing?.itemPos ?? null,
          highlightedNodeId,
          emptyLineHint,
        };
      },
      apply(
        tr: Transaction,
        prev: OutlineDecoPluginState,
        _oldState: EditorState,
        newState: EditorState,
      ): OutlineDecoPluginState {
        const highlightedNodeId = options.getHighlightedNodeId();
        const emptyLineHint = options.getEmptyLineHint();
        const forceRefresh =
          Boolean(tr.getMeta(PM_TX_META.REFRESH_DECOS)) ||
          highlightedNodeId !== prev.highlightedNodeId ||
          emptyLineHint !== prev.emptyLineHint;

        const selFrom = newState.selection.from;
        const selTo = newState.selection.to;
        const newActiveEnclosing =
          selFrom >= 0 && selFrom <= newState.doc.content.size
            ? findEnclosingOutlineItem(newState.doc.resolve(selFrom))
            : null;
        const newActiveItemPos = newActiveEnclosing?.itemPos ?? null;

        if (forceRefresh) {
          return {
            decoSet: buildLivePreviewDecorations(
              newState.doc,
              selFrom,
              selTo,
              options.metaSlots,
              options.needsMetaSlot,
              highlightedNodeId,
              emptyLineHint,
            ),
            activeItemPos: newActiveItemPos,
            highlightedNodeId,
            emptyLineHint,
          };
        }

        if (!tr.docChanged && !tr.selectionSet) {
          return prev;
        }

        let nextSet = prev.decoSet.map(tr.mapping, newState.doc);
        const affectedPositions = new Set<number>();

        if (prev.activeItemPos !== null) {
          const mappedOld = tr.mapping.mapResult(prev.activeItemPos, -1);
          if (!mappedOld.deleted && mappedOld.pos >= 0 && mappedOld.pos < newState.doc.content.size) {
            const oldNode = newState.doc.nodeAt(mappedOld.pos);
            if (oldNode?.type.name === "outlineItem") {
              affectedPositions.add(mappedOld.pos);
            }
          }
        }
        if (newActiveItemPos !== null) {
          affectedPositions.add(newActiveItemPos);
        }

        if (tr.docChanged) {
          const touchedRanges = collectTouchedRanges(tr, newState.doc.content.size);
          for (let i = 0; i < touchedRanges.length; i += 1) {
            const [rangeFrom, rangeTo] = touchedRanges[i]!;
            newState.doc.nodesBetween(rangeFrom, rangeTo, (node, pos) => {
              if (node.type.name === "outlineItem") {
                const headerEnd = getItemHeaderEnd(node, pos);
                if (rangeFrom <= headerEnd && rangeTo >= pos) {
                  affectedPositions.add(pos);
                }
                return true;
              }
              return false;
            });
          }
        }

        const toRemove: Decoration[] = [];
        const toAdd: Decoration[] = [];

        for (const itemPos of affectedPositions) {
          const item = newState.doc.nodeAt(itemPos);
          if (!item || item.type.name !== "outlineItem") continue;
          const headerEnd = getItemHeaderEnd(item, itemPos);
          const existing = nextSet.find(itemPos, headerEnd);
          for (let i = 0; i < existing.length; i += 1) {
            const d = existing[i]!;
            if (isItemOwnDecoration(d, itemPos, item.nodeSize, headerEnd)) {
              toRemove.push(d);
            }
          }
          collectItemOwnDecorations(
            item,
            itemPos,
            selFrom,
            selTo,
            newActiveEnclosing,
            options.metaSlots,
            options.needsMetaSlot,
            highlightedNodeId,
            emptyLineHint,
            toAdd,
          );
        }

        if (toRemove.length > 0) {
          nextSet = nextSet.remove(toRemove);
        }
        if (toAdd.length > 0) {
          nextSet = nextSet.add(newState.doc, toAdd);
        }

        return {
          decoSet: nextSet,
          activeItemPos: newActiveItemPos,
          highlightedNodeId,
          emptyLineHint,
        };
      },
    },
    props: {
      decorations: (state) => outlineDecoPluginKey.getState(state)?.decoSet ?? DecorationSet.empty,
    },
  });
}
