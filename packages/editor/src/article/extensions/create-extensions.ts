import { FileHandler } from "@tiptap/extension-file-handler";
import { Table, TableCell, TableHeader, TableKit, TableView } from "@tiptap/extension-table";
import { Plugin } from "@tiptap/pm/state";
import type {
  AdeThreadBinding,
  EntityCommentId,
  EntityCommentRecord,
  EntityType,
} from "@inkade/core";
import type { Extensions } from "@tiptap/react";
import type React from "react";
import {
  ARTICLE_TYPOGRAPHY_EXTENSION,
  createInkadeBaseExtensions,
} from "../../core/extensions/create-base-extensions.ts";
import type { TaskEmbedSummary } from "../../core/task-embed-types.ts";
import { createInkadeTaskExtension } from "../../task-embed/inkade-task-extension.ts";
import { WikilinkNodeView } from "../node-views/WikilinkNodeView.tsx";
import { AdeThreadChipExtension } from "./ade-thread-chip-extension.tsx";
import { AgentMentionExtension } from "./agent-mention.tsx";
import { InkadeCalloutExtension } from "./callout.ts";
import { InkadeCodeBlockExtension } from "./code-block.ts";
import { InkadeColumnExtension, InkadeColumnsExtension } from "./columns.ts";
import { InkadeHighlightsDecorationExtension } from "./highlights-decoration.ts";
import { InkadeImageExtension } from "./image.ts";
import { InkadeArtifactExtension } from "./inkade-artifact.ts";
import { InkadePendingExtension } from "./inkade-pending.ts";
import { InkadeViewExtension } from "./inkade-view.ts";
import { InkadeInlineMathExtension, InkadeMathBlockExtension } from "./math.ts";
import { InkadeNodeRangeExtension } from "./node-range.ts";
import { InkadeSpeakerNoteExtension } from "./speaker-note.ts";
import { InkadeToggleExtension } from "./toggle.ts";

export { ARTICLE_TYPOGRAPHY_EXTENSION };

type TableViewEditorView = ConstructorParameters<typeof TableView>[2];
type TableViewNode = ConstructorParameters<typeof TableView>[0];

const tableViewsByEditorView = new WeakMap<
  NonNullable<TableViewEditorView>,
  Set<FocusableTableView>
>();

function isCoarsePointerDevice(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(pointer: coarse)").matches;
}

class FocusableTableView extends TableView {
  private readonly editorView: TableViewEditorView | undefined;

  constructor(
    node: TableViewNode,
    cellMinWidth: number,
    view?: TableViewEditorView,
    HTMLAttributes?: Record<string, unknown>,
  ) {
    super(node, cellMinWidth, view, HTMLAttributes);
    this.editorView = view;
    if (view) {
      let views = tableViewsByEditorView.get(view);
      if (!views) {
        views = new Set();
        tableViewsByEditorView.set(view, views);
      }
      views.add(this);
    }
    this.syncTabIndex();
  }

  syncTabIndex(): void {
    const shouldFocusWrapper =
      Boolean(this.editorView) &&
      this.editorView?.editable === false &&
      !isCoarsePointerDevice();
    if (shouldFocusWrapper) {
      if (this.dom.tabIndex !== 0) {
        this.dom.tabIndex = 0;
      }
      return;
    }
    if (this.dom.hasAttribute("tabindex")) {
      this.dom.removeAttribute("tabindex");
    }
  }

  override update(node: TableViewNode): boolean {
    const updated = super.update(node);
    if (updated) {
      this.syncTabIndex();
    }
    return updated;
  }

  destroy(): void {
    if (this.editorView) {
      tableViewsByEditorView.get(this.editorView)?.delete(this);
    }
  }
}

function syncEditorTableViews(view: NonNullable<TableViewEditorView>): void {
  const views = tableViewsByEditorView.get(view);
  if (!views) return;
  for (const tableView of views) {
    tableView.syncTabIndex();
  }
}

const InkadeTable = Table.extend({
  addProseMirrorPlugins() {
    return [
      ...(this.parent?.() ?? []),
      new Plugin({
        view: (editorView) => {
          syncEditorTableViews(editorView);
          return {
            update: (view) => {
              syncEditorTableViews(view);
            },
          };
        },
      }),
    ];
  },
});

function buildInkadeTableCellAttributes() {
  return {
    highlightColor: {
      default: null,
      parseHTML: (el: HTMLElement) => el.getAttribute("data-highlight-color") ?? null,
      renderHTML: (attrs: Record<string, unknown>) =>
        typeof attrs.highlightColor === "string" && attrs.highlightColor
          ? {
              "data-highlight-color": attrs.highlightColor,
              style: `background-color: ${attrs.highlightColor}`,
            }
          : {},
    },
    align: {
      default: null,
      parseHTML: (el: HTMLElement) =>
        el.getAttribute("data-align") || el.style.textAlign || null,
      renderHTML: (attrs: Record<string, unknown>) =>
        typeof attrs.align === "string" && attrs.align
          ? {
              "data-align": attrs.align,
              style: `text-align: ${attrs.align}`,
            }
          : {},
    },
  };
}

export const InkadeTableCell = TableCell.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...buildInkadeTableCellAttributes(),
    };
  },
});

export const InkadeTableHeader = TableHeader.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...buildInkadeTableCellAttributes(),
    };
  },
});

export interface CreateEditorExtensionsOptions {
  readonly emptyDocPlaceholder: string;
  readonly focusedLinePlaceholder: string;
  readonly getEmptyDocPlaceholder?: (() => string) | undefined;
  readonly getFocusedLinePlaceholder?: (() => string) | undefined;
  readonly getBindingById: (id: string) => AdeThreadBinding | undefined;
  readonly commentTargetType?: EntityType | undefined;
  readonly getComments?: (() => readonly EntityCommentRecord[]) | undefined;
  readonly getActiveCommentId?: (() => EntityCommentId | null) | undefined;
  readonly getHoveredCommentId?: (() => EntityCommentId | null) | undefined;
  readonly resolveTask?: ((taskId: string) => TaskEmbedSummary | null | undefined) | undefined;
  readonly onToggleTaskComplete?: ((taskId: string, nextCompleted: boolean) => void | Promise<unknown>) | undefined;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenWikilink?: ((target: string, event?: React.MouseEvent) => void) | undefined;
  readonly onFilesDroppedOrPasted?: ((files: File[], pos?: number) => void) | undefined;
}

export function createArticleEditorExtensions({
  emptyDocPlaceholder,
  focusedLinePlaceholder,
  getEmptyDocPlaceholder,
  getFocusedLinePlaceholder,
  getBindingById,
  commentTargetType,
  getComments,
  getActiveCommentId,
  getHoveredCommentId,
  resolveTask,
  onToggleTaskComplete,
  onOpenTask,
  onOpenBinding,
  onOpenWikilink,
  onFilesDroppedOrPasted,
}: CreateEditorExtensionsOptions): Extensions {
  return createInkadeBaseExtensions({
    preset: "full",
    linkOnPaste: true,
    includeTypography: true,
    placeholder: ({ editor, node }) => {
      if (editor.isEmpty) return getEmptyDocPlaceholder?.() ?? emptyDocPlaceholder;
      if (node.type.name === "paragraph") {
        return getFocusedLinePlaceholder?.() ?? focusedLinePlaceholder;
      }
      return "";
    },
    onOpenWikilink,
    wikilinkNodeView: WikilinkNodeView,
    extraExtensions: [
      TableKit.configure({
        table: false,
        tableCell: false,
        tableHeader: false,
      }),
      InkadeTable.configure({
        resizable: true,
        View: FocusableTableView,
      }),
      InkadeTableCell,
      InkadeTableHeader,
      InkadeImageExtension,
      InkadePendingExtension,
      InkadeViewExtension,
      InkadeArtifactExtension,
      createInkadeTaskExtension({
        resolveTask,
        onToggleTaskComplete,
        onOpenTask,
        onOpenBinding,
      }),
      InkadeCodeBlockExtension,
      InkadeNodeRangeExtension.configure({
        key: "Mod",
      }),
      ...(onFilesDroppedOrPasted
        ? [
            FileHandler.configure({
              consumePasteEvent: true,
              onDrop: (_editor, files, pos) => {
                if (files.length > 0) {
                  onFilesDroppedOrPasted(files, pos);
                }
              },
              onPaste: (_editor, files) => {
                if (files.length > 0) {
                  onFilesDroppedOrPasted(files);
                }
              },
            }),
          ]
        : []),
      InkadeCalloutExtension,
      InkadeToggleExtension,
      InkadeColumnsExtension,
      InkadeColumnExtension,
      InkadeMathBlockExtension,
      InkadeInlineMathExtension,
      InkadeSpeakerNoteExtension,
      AdeThreadChipExtension.configure({
        onOpenBinding,
        getBindingById,
      }),
      AgentMentionExtension.configure({
        onOpenBinding,
        getBindingById,
      }),
      ...(getComments
        ? [
            InkadeHighlightsDecorationExtension.configure({
              targetType: commentTargetType ?? "document",
              getComments,
              getActiveCommentId: getActiveCommentId ?? (() => null),
              getHoveredCommentId: getHoveredCommentId ?? (() => null),
            }),
          ]
        : []),
    ],
  });
}
