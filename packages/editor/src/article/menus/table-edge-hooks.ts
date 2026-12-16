"use client";

import type { Editor } from "@tiptap/react";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { EditorContextMenuState } from "./EditorContextMenu.tsx";
import {
  ensureSelectionInTable,
  findEdgeCell,
  getMountedEditorView,
  isTouchOrNarrowTableViewport,
  measureTableEdgeGeometry,
  resolveActiveTableElement,
  resolveViewportSize,
  sameTableEdgeMeasurement,
  selectCellInTable,
  type TableEdgeMeasurement,
} from "./table-edge-geometry.ts";

const HOVER_CLEAR_DELAY_MS = 120;

/**
 * Tracks which table should own the edge rails: the caret's table while active, with a short
 * desktop mouse-hover grace period. Touch/narrow viewports activate strictly via table focus
 * or caret placement so synthetic touch mouseover events never leave stale overlays behind.
 */
export function useTableEdgeTarget(editor: Editor) {
  const [tableEl, setTableEl] = useState<HTMLTableElement | null>(null);
  const hoveredTableRef = useRef<HTMLTableElement | null>(null);
  const handlesHoveredRef = useRef(false);
  const frameRef = useRef<number | null>(null);
  const hoverClearTimerRef = useRef<number | null>(null);

  const refreshTarget = useCallback((): void => {
    if (typeof requestAnimationFrame === "undefined" || frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      const touchOnly = isTouchOrNarrowTableViewport();
      const next = resolveActiveTableElement(editor) ?? (touchOnly ? null : hoveredTableRef.current);
      setTableEl((prev) => (prev === next ? prev : next));
    });
  }, [editor]);

  useEffect(() => {
    refreshTarget();
    let dom: HTMLElement | null = null;

    const handleMouseOver = (event: MouseEvent): void => {
      if (isTouchOrNarrowTableViewport()) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const table = target.closest("table");
      const next = table instanceof HTMLTableElement ? table : null;
      if (next === hoveredTableRef.current) return;
      hoveredTableRef.current = next;
      refreshTarget();
    };
    const handleMouseLeave = (): void => {
      if (handlesHoveredRef.current) return;
      if (hoverClearTimerRef.current !== null) {
        window.clearTimeout(hoverClearTimerRef.current);
      }
      hoverClearTimerRef.current = window.setTimeout(() => {
        hoverClearTimerRef.current = null;
        if (handlesHoveredRef.current) return;
        hoveredTableRef.current = null;
        refreshTarget();
      }, HOVER_CLEAR_DELAY_MS);
    };
    const detachDomListeners = (): void => {
      dom?.removeEventListener("mouseover", handleMouseOver);
      dom?.removeEventListener("mouseleave", handleMouseLeave);
      dom = null;
    };
    // The editor may be created before its DOM element exists (`/docs/new` lazy creation). Tiptap
    // emits `mount` once the view attaches, so listeners bind then instead of reading `view.dom`
    // while it still throws "The editor view is not available".
    const attachDomListeners = (): void => {
      const view = getMountedEditorView(editor);
      if (!view || dom === view.dom) return;
      detachDomListeners();
      dom = view.dom;
      dom.addEventListener("mouseover", handleMouseOver);
      dom.addEventListener("mouseleave", handleMouseLeave);
      refreshTarget();
    };
    const handleMount = (): void => attachDomListeners();
    const handleUnmount = (): void => {
      detachDomListeners();
      hoveredTableRef.current = null;
      setTableEl(null);
    };

    attachDomListeners();
    editor.on("mount", handleMount);
    editor.on("unmount", handleUnmount);
    editor.on("selectionUpdate", refreshTarget);
    editor.on("transaction", refreshTarget);
    window.addEventListener("resize", refreshTarget);
    window.visualViewport?.addEventListener("resize", refreshTarget);
    return () => {
      detachDomListeners();
      editor.off("mount", handleMount);
      editor.off("unmount", handleUnmount);
      editor.off("selectionUpdate", refreshTarget);
      editor.off("transaction", refreshTarget);
      window.removeEventListener("resize", refreshTarget);
      window.visualViewport?.removeEventListener("resize", refreshTarget);
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
      if (hoverClearTimerRef.current !== null) {
        window.clearTimeout(hoverClearTimerRef.current);
        hoverClearTimerRef.current = null;
      }
    };
  }, [editor, refreshTarget]);

  const handleHandlesEnter = useCallback((): void => {
    handlesHoveredRef.current = true;
    if (hoverClearTimerRef.current !== null) {
      window.clearTimeout(hoverClearTimerRef.current);
      hoverClearTimerRef.current = null;
    }
  }, []);

  const handleHandlesLeave = useCallback((): void => {
    handlesHoveredRef.current = false;
    if (editor.isActive("table")) return;
    hoveredTableRef.current = null;
    refreshTarget();
  }, [editor, refreshTarget]);

  const resolveTargetTable = useCallback((): HTMLTableElement | null => {
    const table = resolveActiveTableElement(editor) ?? hoveredTableRef.current ?? tableEl;
    if (!table) return null;
    return ensureSelectionInTable(editor, table) ? table : null;
  }, [editor, tableEl]);

  return { tableEl, refreshTarget, handleHandlesEnter, handleHandlesLeave, resolveTargetTable };
}

/** Measures the target table, its `.tableWrapper`, and scroll viewport in sync with scroll/resize. */
export function useTableEdgeViewportRect(
  tableEl: HTMLTableElement | null,
  refreshTarget: () => void,
): TableEdgeMeasurement | null {
  const [measurement, setMeasurement] = useState<TableEdgeMeasurement | null>(null);

  useEffect(() => {
    if (!tableEl) {
      setMeasurement(null);
      return;
    }
    let frame: number | null = null;
    const measure = (): void => {
      frame = null;
      if (!tableEl.isConnected) {
        setMeasurement(null);
        refreshTarget();
        return;
      }
      const next = measureTableEdgeGeometry(tableEl, resolveViewportSize());
      setMeasurement((prev) => (sameTableEdgeMeasurement(prev, next) ? prev : next));
    };
    const schedule = (): void => {
      if (frame !== null || typeof requestAnimationFrame === "undefined") return;
      frame = requestAnimationFrame(measure);
    };

    measure();
    const wrapperEl = tableEl.closest<HTMLElement>(".tableWrapper");
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(tableEl);
    if (wrapperEl) observer?.observe(wrapperEl);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    return () => {
      observer?.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [refreshTarget, tableEl]);

  return measurement;
}

export interface TableEdgeActionDeps {
  readonly editor: Editor;
  readonly resolveTargetTable: () => HTMLTableElement | null;
  readonly refreshTarget: () => void;
  readonly setMenuState: (next: EditorContextMenuState | null) => void;
}

/** Row/column rail commands: select the edge cell first so Tiptap appends where the rail sits. */
export function useTableEdgeActions({
  editor,
  resolveTargetTable,
  refreshTarget,
  setMenuState,
}: TableEdgeActionDeps) {
  const handleAddRow = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>): void => {
      event.preventDefault();
      const table = resolveTargetTable();
      if (!table) return;
      const edgeCell = findEdgeCell(table, "bottom");
      if (edgeCell) selectCellInTable(editor, edgeCell);
      editor.chain().focus().addRowAfter().run();
      refreshTarget();
    },
    [editor, refreshTarget, resolveTargetTable],
  );

  const handleAddColumn = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>): void => {
      event.preventDefault();
      const table = resolveTargetTable();
      if (!table) return;
      const edgeCell = findEdgeCell(table, "right");
      if (edgeCell) selectCellInTable(editor, edgeCell);
      editor.chain().focus().addColumnAfter().run();
      refreshTarget();
    },
    [editor, refreshTarget, resolveTargetTable],
  );

  const handleOpenMenu = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>): void => {
      event.preventDefault();
      if (!resolveTargetTable()) return;
      const buttonRect = event.currentTarget.getBoundingClientRect();
      setMenuState({
        x: buttonRect.left,
        y: buttonRect.bottom + 4,
        href: null,
        wikilinkTarget: null,
        inTable: true,
      });
    },
    [resolveTargetTable, setMenuState],
  );

  return { handleAddRow, handleAddColumn, handleOpenMenu };
}
