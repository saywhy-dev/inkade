"use client";

import type { DocumentId } from "@inkade/core";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { EditorContextMenu, type EditorContextMenuState } from "./EditorContextMenu.tsx";
import { getActiveInkadeSkin, resolveEditorDomAnchor } from "./floating-menu-helpers.ts";
import { TableEdgeRailButtons } from "./TableEdgeRailButtons.tsx";
import { isTableRectVisible, resolveViewportSize } from "./table-edge-geometry.ts";
import {
  useTableEdgeActions,
  useTableEdgeTarget,
  useTableEdgeViewportRect,
} from "./table-edge-hooks.ts";

export interface TableEdgeHandlesProps {
  readonly editor: Editor;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onOpenWikilink?: ((target: string, event?: React.MouseEvent) => void) | undefined;
  readonly onExtractBlockToDocument?:
    | ((payload: {
        readonly markdown: string;
        readonly titleHint: string;
        readonly replaceRange?: { readonly from: number; readonly to: number } | undefined;
      }) => void)
    | undefined;
}

/**
 * Linear-craft edge affordances for the active table: one hairline row rail below the table,
 * one hairline column rail on its right edge, and a tiny `⋯` action button. Replaces the removed
 * 16-button floating table toolbar while keeping tables fully operable on touch/mobile WebViews.
 */
export function TableEdgeHandles({
  editor,
  onOpenDocument,
  onOpenWikilink,
  onExtractBlockToDocument,
}: TableEdgeHandlesProps): React.ReactElement | null {
  const { tableEl, refreshTarget, handleHandlesEnter, handleHandlesLeave, resolveTargetTable } =
    useTableEdgeTarget(editor);
  const rect = useTableEdgeViewportRect(tableEl, refreshTarget);
  const [menuState, setMenuState] = useState<EditorContextMenuState | null>(null);
  const { handleAddRow, handleAddColumn, handleOpenMenu } = useTableEdgeActions({
    editor,
    resolveTargetTable,
    refreshTarget,
    setMenuState,
  });

  const viewport = resolveViewportSize();
  const rectVisible = isTableRectVisible(rect, viewport);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="contents"
      data-skin={getActiveInkadeSkin(resolveEditorDomAnchor(editor))}
    >
      {rect && rectVisible ? (
        <div
          className="pointer-events-none fixed inset-0 z-[var(--z-popup)]"
          data-testid="table-edge-handles"
          onMouseEnter={handleHandlesEnter}
          onMouseLeave={handleHandlesLeave}
        >
          <TableEdgeRailButtons
            onAddColumn={handleAddColumn}
            onAddRow={handleAddRow}
            onOpenMenu={handleOpenMenu}
            rect={rect}
            viewport={viewport}
          />
        </div>
      ) : null}
      <EditorContextMenu
        editor={editor}
        menuState={menuState}
        onClose={() => setMenuState(null)}
        onExtractBlockToDocument={onExtractBlockToDocument}
        onOpenDocument={onOpenDocument}
        onOpenWikilink={onOpenWikilink}
      />
    </div>,
    document.body,
  );
}
