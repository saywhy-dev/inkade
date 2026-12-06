import { type AdeThreadBinding, type DocumentId, type OutlineNodeId } from "@inkade/core";
import type { EditorView } from "@tiptap/pm/view";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { getOutlineItemAttrs } from "../outline-schema.ts";
import { resolveOutlineNodeMetaViewModel } from "./outline-meta-view-model.ts";
import { markRefreshDecosTr } from "./pm-helpers.ts";
import type { OutlineLatestState } from "./types.ts";

export interface UseOutlineMetaSlotsOptions {
  readonly viewRef: React.RefObject<EditorView | null>;
  readonly metaSlotsMapRef: React.RefObject<Map<string, HTMLElement>>;
  readonly isApplyingExternalRef: React.RefObject<boolean>;
  readonly latestRef: React.RefObject<OutlineLatestState>;
  readonly bindings: readonly AdeThreadBinding[];
  readonly rolloverDocDatesById?: ReadonlyMap<DocumentId, string> | undefined;
  readonly highlightedNodeId?: OutlineNodeId | null | undefined;
}

function buildBindingsSignature(bindings: readonly AdeThreadBinding[]): string {
  if (bindings.length === 0) return "";
  return bindings
    .map((b) => `${b.id}:${b.nodeId ?? ""}:${b.status}:${b.lastSyncedAt}:${b.unreadResult}`)
    .sort()
    .join("|");
}

export function useOutlineMetaSlots({
  viewRef,
  metaSlotsMapRef,
  isApplyingExternalRef,
  latestRef,
  bindings,
  rolloverDocDatesById,
  highlightedNodeId,
}: UseOutlineMetaSlotsOptions) {
  const [metaSlotEntries, setMetaSlotEntries] = useState<
    Array<{ readonly nodeId: string; readonly el: HTMLElement }>
  >([]);
  const lastMetaSnapshotRef = useRef<
    ReadonlyArray<{ readonly nodeId: string; readonly el: HTMLElement; readonly signature: string }>
  >([]);

  const syncMetaSlotsState = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;

    // Prune disconnected DOM slot elements to prevent long-session leaks
    for (const [id, el] of metaSlotsMapRef.current.entries()) {
      if (!el.isConnected) {
        metaSlotsMapRef.current.delete(id);
      }
    }

    if (lastMetaSnapshotRef.current.length === 0 && metaSlotsMapRef.current.size === 0) {
      return;
    }

    const activeSnapshot: Array<{
      readonly nodeId: string;
      readonly el: HTMLElement;
      readonly signature: string;
    }> = [];
    const seen = new Set<string>();
    const activeById = latestRef.current.activeById;
    const bindingsByNode = latestRef.current.bindingsByNode;

    view.state.doc.descendants((node) => {
      if (node.type.name === "outlineItem") {
        const attrs = getOutlineItemAttrs(node.attrs);
        const id = attrs.nodeId;
        if (id && !seen.has(id)) {
          const el = metaSlotsMapRef.current.get(id);
          if (el && el.isConnected) {
            seen.add(id);
            const vm = resolveOutlineNodeMetaViewModel(
              attrs,
              activeById,
              bindingsByNode,
              rolloverDocDatesById,
            );
            activeSnapshot.push({ nodeId: id, el, signature: vm.signature });
          }
        }
      }
      return true;
    });

    const prevSnapshot = lastMetaSnapshotRef.current;
    if (
      prevSnapshot.length === activeSnapshot.length &&
      prevSnapshot.every((prevItem, idx) => {
        const nextItem = activeSnapshot[idx];
        return (
          nextItem !== undefined &&
          prevItem.nodeId === nextItem.nodeId &&
          prevItem.el === nextItem.el &&
          prevItem.signature === nextItem.signature
        );
      })
    ) {
      return;
    }

    lastMetaSnapshotRef.current = activeSnapshot;
    setMetaSlotEntries(activeSnapshot.map(({ nodeId, el }) => ({ nodeId, el })));
  }, [latestRef, metaSlotsMapRef, rolloverDocDatesById, viewRef]);

  const bindingsSignature = buildBindingsSignature(bindings);
  const prevRefreshKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const view = viewRef.current;
    const refreshKey = `${highlightedNodeId ?? ""}|${bindingsSignature}`;
    if (!view || prevRefreshKeyRef.current === refreshKey) return;
    prevRefreshKeyRef.current = refreshKey;

    const tr = markRefreshDecosTr(view.state.tr);
    isApplyingExternalRef.current = true;
    try {
      view.dispatch(tr);
    } finally {
      isApplyingExternalRef.current = false;
    }
    requestAnimationFrame(() => syncMetaSlotsState());
  }, [bindingsSignature, highlightedNodeId, isApplyingExternalRef, syncMetaSlotsState, viewRef]);

  return {
    metaSlotEntries,
    syncMetaSlotsState,
  };
}
