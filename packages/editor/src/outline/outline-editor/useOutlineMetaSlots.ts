import { type AdeThreadBinding, type DocumentId, type OutlineNodeId } from "@inkade/core";
import type { EditorView } from "@tiptap/pm/view";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
    .map(
      (b) =>
        `${b.id}:${b.target.entityType}:${b.target.entityId}:${b.status}:${b.lastSyncedAt}:${b.unreadResult}`,
    )
    .sort()
    .join("|");
}

function buildRolloverDatesSignature(
  rolloverDocDatesById?: ReadonlyMap<DocumentId, string>,
): string {
  if (!rolloverDocDatesById || rolloverDocDatesById.size === 0) return "";
  return [...rolloverDocDatesById.entries()]
    .map(([docId, date]) => `${docId}:${date}`)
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
  const rolloverDocDatesRef = useRef(rolloverDocDatesById);
  useLayoutEffect(() => {
    rolloverDocDatesRef.current = rolloverDocDatesById;
  });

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
              rolloverDocDatesRef.current,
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
  }, [latestRef, metaSlotsMapRef, viewRef]);

  const bindingsSignature = buildBindingsSignature(bindings);
  const rolloverDatesSignature = buildRolloverDatesSignature(rolloverDocDatesById);
  const prevRefreshKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const view = viewRef.current;
    const refreshKey = `${highlightedNodeId ?? ""}|${bindingsSignature}|${rolloverDatesSignature}`;
    if (!view || prevRefreshKeyRef.current === refreshKey) return;
    prevRefreshKeyRef.current = refreshKey;

    const tr = markRefreshDecosTr(view.state.tr);
    isApplyingExternalRef.current = true;
    try {
      view.dispatch(tr);
    } finally {
      isApplyingExternalRef.current = false;
    }
    let cancelled = false;
    const rafId = requestAnimationFrame(() => {
      if (!cancelled) syncMetaSlotsState();
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [
    bindingsSignature,
    highlightedNodeId,
    isApplyingExternalRef,
    rolloverDatesSignature,
    syncMetaSlotsState,
    viewRef,
  ]);

  return {
    metaSlotEntries,
    syncMetaSlotsState,
  };
}
