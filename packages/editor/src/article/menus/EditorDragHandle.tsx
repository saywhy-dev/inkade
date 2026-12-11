"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, Menu, MenuTrigger } from "@inkade/ui";
import DragHandle from "@tiptap/extension-drag-handle-react";
import { type Editor, useEditorState } from "@tiptap/react";
import { GripVerticalIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useRef, useState } from "react";
import type { PromoteChecklistToTaskHandler } from "../../core/task-embed-types.ts";
import { isConvertibleArticleBlockType } from "./block-turn-into.ts";
import { insertSlashLineAdjacent, type DragBlockTarget } from "./drag-handle-actions.ts";
import { DragHandleActionMenu } from "./DragHandleActionMenu.tsx";
import {
  hideAllEditorBubbleMenus,
  shouldHideDragHandleForSelection,
} from "./floating-menu-helpers.ts";

export interface EditorDragHandleProps {
  readonly editor: Editor;
  readonly onPromoteChecklistToTask?: PromoteChecklistToTaskHandler | undefined;
  readonly onExtractBlockToDocument?:
    | ((payload: {
        readonly markdown: string;
        readonly titleHint: string;
        readonly replaceRange?: { readonly from: number; readonly to: number } | undefined;
      }) => void)
    | undefined;
}

const DRAG_HANDLE_POSITION_CONFIG = {
  placement: "left-start" as const,
  strategy: "absolute" as const,
};

type DragHandleNestedConfig = Exclude<
  React.ComponentProps<typeof DragHandle>["nested"],
  boolean | undefined
>;

const DRAG_HANDLE_NESTED_CONFIG: DragHandleNestedConfig = {
  defaultRules: true,
  edgeDetection: "none",
  rules: [
    {
      id: "excludeTableCalloutQuoteDescendants",
      evaluate: ({ $pos, depth }) => {
        for (let d = depth - 1; d >= 1; d -= 1) {
          const ancestorName = $pos.node(d).type.name;
          if (
            ancestorName === "table" ||
            ancestorName === "inkadeCallout" ||
            ancestorName === "blockquote"
          ) {
            return 1000;
          }
        }
        return 0;
      },
    },
  ],
};

export function EditorDragHandle({
  editor,
  onPromoteChecklistToTask,
  onExtractBlockToDocument,
}: EditorDragHandleProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [activeTarget, setActiveTarget] = useState<DragBlockTarget | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [actionFilter, setActionFilter] = useState("");
  const hasActiveTextSelection = useEditorState({
    editor,
    selector: (ctx) => shouldHideDragHandleForSelection(ctx.editor.state.selection),
  });
  const gripRef = useRef<HTMLButtonElement | null>(null);
  const didDragRef = useRef(false);

  const handleMenuOpenChange = (nextOpen: boolean): void => {
    setMenuOpen(nextOpen);
    if (!nextOpen) {
      setActionFilter("");
    }
    try {
      editor.view.dispatch(editor.state.tr.setMeta("lockDragHandle", nextOpen));
    } catch {
      // Ignore if view is unmounted
    }
  };

  const canTurnBlockInto = activeTarget
    ? isConvertibleArticleBlockType(activeTarget.node.type.name)
    : false;

  return (
    <DragHandle
      className={cn(
        "inkade-drag-handle not-typeset z-10 hidden items-center gap-0.5 -my-0.5 py-0.5 pr-2 data-[target-kind=listItem]:pr-7 data-[target-kind=taskItem]:pr-3 md:flex",
        hasActiveTextSelection && "pointer-events-none opacity-0",
      )}
      computePositionConfig={DRAG_HANDLE_POSITION_CONFIG}
      editor={editor}
      nested={DRAG_HANDLE_NESTED_CONFIG}
      onElementDragEnd={() => {
        try {
          if (!editor.isDestroyed) {
            editor.view.dispatch(
              editor.state.tr.setMeta("hideDragHandle", true).setMeta("addToHistory", false),
            );
          }
        } catch {
          // Ignore if view is unmounted
        }
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => {
            didDragRef.current = false;
          });
        } else {
          didDragRef.current = false;
        }
      }}
      onElementDragStart={() => {
        didDragRef.current = true;
        if (menuOpen) {
          handleMenuOpenChange(false);
        }
        hideAllEditorBubbleMenus(editor);
      }}
      onNodeChange={({ node, pos }) => {
        if (menuOpen) return;
        const handleEl = gripRef.current?.closest<HTMLElement>(".inkade-drag-handle");
        if (handleEl) {
          handleEl.dataset.targetKind = node?.type.name ?? "";
        }
        setActiveTarget((prev) => {
          if (!node) return prev === null ? prev : null;
          if (prev && prev.pos === pos && prev.node === node) return prev;
          return { node, pos };
        });
      }}
    >
      <div className="flex items-center gap-0.5 pt-0.5">
        <Button
          aria-label={t("editor.blockHandleInsertAria")}
          className="size-5 text-muted-foreground/75 hover:text-foreground"
          onClick={(e) => {
            if (activeTarget) {
              insertSlashLineAdjacent(editor, activeTarget, e.altKey ? "above" : "below");
            }
          }}
          size="icon-xs"
          title={`${t("editor.blockHandleInsertAria")} · ${t("editor.insertBlockAbove")}`}
          type="button"
          variant="ghost"
        >
          <PlusIcon className="size-3.5" />
        </Button>

        <div className="relative inline-flex">
          <button
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            aria-label={t("editor.blockHandleMenuAria")}
            className="inline-flex size-5 cursor-grab items-center justify-center rounded-md text-muted-foreground/75 transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] active:cursor-grabbing"
            data-drag-handle-grip="true"
            onClick={() => {
              if (didDragRef.current) return;
              handleMenuOpenChange(!menuOpen);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              handleMenuOpenChange(true);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                handleMenuOpenChange(true);
              }
            }}
            onMouseDown={() => {
              didDragRef.current = false;
            }}
            ref={gripRef}
            type="button"
          >
            <GripVerticalIcon className="size-3.5" />
          </button>

          <Menu onOpenChange={handleMenuOpenChange} open={menuOpen}>
            <MenuTrigger
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 opacity-0"
              tabIndex={-1}
            />
            <DragHandleActionMenu
              actionFilter={actionFilter}
              activeTarget={activeTarget}
              canTurnBlockInto={canTurnBlockInto}
              editor={editor}
              onChangeFilter={setActionFilter}
              onCloseMenu={() => handleMenuOpenChange(false)}
              onExtractBlockToDocument={onExtractBlockToDocument}
              onPromoteChecklistToTask={onPromoteChecklistToTask}
            />
          </Menu>
        </div>
      </div>
    </DragHandle>
  );
}
