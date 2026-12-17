"use client";

import type { DocumentId } from "@inkade/core";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { useState } from "react";
import { EditorPortal } from "../../core/EditorPortal.tsx";
import { EditorContextMenu, type EditorContextMenuState } from "./EditorContextMenu.tsx";
import { resolveEditorDomAnchor } from "./floating-menu-helpers.ts";
import { TableEdgeRailButtons } from "./TableEdgeRailButtons.tsx";
import {
  isTableRectVisible,
  isTouchOrNarrowTableViewport,
  resolveViewportSize,
} from "./table-edge-geometry.ts";
import {
  useTableEdgeActions,
  useTableEdgeTarget,
  useTableEdgeViewportRect,
} from "./table-edge-hooks.ts";

export interface TableEdgeHandlesProps {
  readonly editor: Editor;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onOpenWikilink?: ((target: string, event?: MouseEvent | React.MouseEvent) => void) | undefined;
  readonly onExtractBlockToDocument?:
    | ((payload: {
        readonly markdown: string;
        readonly titleHint: string;
        readonly replaceRange?: { readonly from: number; readonly to: number } | undefined;
      }) => void)
    | undefined;
}

/**
 * Linear-craft edge affordances for the active table: desktop hairline row/column rails (or a
 * top-right outer dock when overflowing horizontally), and a compact outer touch pill bar on mobile.
 */
export function TableEdgeHandles({
  editor,
  onOpenDocument,
  onOpenWikilink,
  onExtractBlockToDocument,
}: TableEdgeHandlesProps): React.ReactElement | null {
  const { tableEl, refreshTarget, handleHandlesEnter, handleHandlesLeave, resolveTargetTable } =
    useTableEdgeTarget(editor);
  const measurement = useTableEdgeViewportRect(tableEl, refreshTarget);
  const [menuState, setMenuState] = useState<EditorContextMenuState | null>(null);
  const { handleAddRow, handleAddColumn, handleOpenMenu } = useTableEdgeActions({
    editor,
    resolveTargetTable,
    refreshTarget,
    setMenuState,
  });

  const viewport = resolveViewportSize();
  const rect = measurement?.rect ?? null;
  const rectVisible = isTableRectVisible(rect, viewport);
  if ((!measurement || !rectVisible) && menuState === null) {
    return null;
  }
  const isTouchOrNarrow = isTouchOrNarrowTableViewport(viewport);

  return (
    <EditorPortal anchor={resolveEditorDomAnchor(editor)} overlay={menuState !== null}>
      {measurement && rectVisible ? (
        <div
          className="pointer-events-none fixed inset-0 z-[var(--z-popup)]"
          data-testid="table-edge-handles"
          onMouseEnter={handleHandlesEnter}
          onMouseLeave={handleHandlesLeave}
        >
          <TableEdgeRailButtons
            bounds={measurement.bounds}
            isTouchOrNarrow={isTouchOrNarrow}
            onAddColumn={handleAddColumn}
            onAddRow={handleAddRow}
            onOpenMenu={handleOpenMenu}
            rect={measurement.rect}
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
    </EditorPortal>
  );
}
