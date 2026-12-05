"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "@inkade/ui";
import DragHandle from "@tiptap/extension-drag-handle-react";
import type { Node as PMNode } from "@tiptap/pm/model";
import { type Editor, type JSONContent, useEditorState } from "@tiptap/react";
import { AddIcon } from "@solar-icons/react/linear/add";
import { AltArrowRightIcon } from "@solar-icons/react/linear/alt-arrow-right";
import { ArrowDownIcon } from "@solar-icons/react/linear/arrow-down";
import { ArrowUpIcon } from "@solar-icons/react/linear/arrow-up";
import { CheckSquareIcon } from "@solar-icons/react/linear/check-square";
import { CodeIcon } from "@solar-icons/react/linear/code";
import { CopyIcon } from "@solar-icons/react/linear/copy";
import { ExportIcon } from "@solar-icons/react/linear/export";
import { GripVerticalIcon } from "@solar-icons/react/linear/grip-vertical";
import { InfoCircleIcon } from "@solar-icons/react/linear/info-circle";
import { ListIcon } from "@solar-icons/react/linear/list";
import { ListOrderedIcon } from "@solar-icons/react/linear/list-ordered";
import { ParagraphIcon } from "@solar-icons/react/linear/paragraph";
import { QuoteIcon } from "@solar-icons/react/linear/quote";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import { useRef, useState } from "react";
import { sanitizeSerializedMarkdown } from "../markdown-utils.ts";
import type { BlockTurnIntoTarget } from "../types.ts";
import { convertArticleBlockAtPos, isConvertibleArticleBlockType } from "./block-turn-into.ts";
import {
  hideAllEditorBubbleMenus,
  shouldHideDragHandleForSelection,
} from "./floating-menu-helpers.ts";

export interface EditorDragHandleProps {
  readonly editor: Editor;
  readonly onExtractBlockToDocument?: ((payload: {
    readonly markdown: string;
    readonly titleHint: string;
    readonly replaceRange?: { readonly from: number; readonly to: number } | undefined;
  }) => void) | undefined;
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
  onExtractBlockToDocument,
}: EditorDragHandleProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [activeTarget, setActiveTarget] = useState<{
    readonly node: PMNode;
    readonly pos: number;
  } | null>(null);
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

  const resolveTopLevelPos = (pos: number): number => {
    try {
      const resolved = editor.state.doc.resolve(Math.min(pos, editor.state.doc.content.size));
      return resolved.depth >= 1 ? resolved.before(1) : pos;
    } catch {
      return pos;
    }
  };

  /**
   * Resolves a safe sibling insertion position after `activeTarget`, walking up out of
   * strict containers (e.g. `bulletList` / `orderedList` / `taskList`) so block inserts stay valid.
   */
  const resolveBlockInsertPos = (pos: number, node: PMNode): { readonly insertPos: number; readonly nodePos: number; readonly targetNode: PMNode } => {
    const paragraphType = editor.state.schema.nodes.paragraph;
    if (!paragraphType) {
      return { insertPos: pos + node.nodeSize, nodePos: pos, targetNode: node };
    }
    try {
      let currentPos = pos;
      let currentNode = node;
      let $after = editor.state.doc.resolve(Math.min(currentPos + currentNode.nodeSize, editor.state.doc.content.size));
      while ($after.depth >= 1 && !$after.parent.canReplaceWith($after.index(), $after.index(), paragraphType)) {
        const parentPos = $after.before($after.depth);
        const parentNode = editor.state.doc.nodeAt(parentPos);
        if (!parentNode) break;
        currentPos = parentPos;
        currentNode = parentNode;
        $after = editor.state.doc.resolve(Math.min(currentPos + currentNode.nodeSize, editor.state.doc.content.size));
      }
      return {
        insertPos: Math.min(currentPos + currentNode.nodeSize, editor.state.doc.content.size),
        nodePos: currentPos,
        targetNode: currentNode,
      };
    } catch {
      return { insertPos: pos + node.nodeSize, nodePos: pos, targetNode: node };
    }
  };

  const insertBlockAdjacentAndSlash = (placement: "below" | "above"): void => {
    if (!activeTarget) return;
    const node = editor.state.doc.nodeAt(activeTarget.pos);
    if (!node) return;
    const { insertPos, nodePos } = resolveBlockInsertPos(activeTarget.pos, node);
    const targetPos = placement === "above" ? nodePos : insertPos;
    editor
      .chain()
      .focus()
      .insertContentAt(targetPos, { type: "paragraph", content: [{ type: "text", text: "/" }] })
      .setTextSelection(Math.min(targetPos + 2, editor.state.doc.content.size + 5))
      .run();
  };

  const extractBlockToDocument = (): void => {
    if (!activeTarget || !onExtractBlockToDocument) return;
    const topPos = resolveTopLevelPos(activeTarget.pos);
    const topNode = editor.state.doc.nodeAt(topPos);
    if (!topNode) return;
    const blockJson = topNode.toJSON() as JSONContent;
    const rawMd = editor.markdown?.serialize({
      type: "doc",
      content: [blockJson],
    });
    const markdown = (rawMd ? sanitizeSerializedMarkdown(rawMd) : topNode.textContent).trim();
    const firstLine = (topNode.textContent.split("\n")[0] ?? "").trim().replace(/^#+\s*/, "");
    const titleHint = firstLine.slice(0, 80);
    handleMenuOpenChange(false);
    onExtractBlockToDocument({
      markdown: markdown || titleHint,
      titleHint,
      replaceRange: { from: topPos, to: topPos + topNode.nodeSize },
    });
  };

  const moveBlockDirection = (direction: "up" | "down"): void => {
    if (!activeTarget) return;
    const pos = resolveTopLevelPos(activeTarget.pos);
    const { state, view } = editor;
    const node = state.doc.nodeAt(pos);
    if (!node) return;

    const topNodes: Array<{ pos: number; size: number }> = [];
    state.doc.forEach((child, offset) => {
      topNodes.push({ pos: offset, size: child.nodeSize });
    });

    const idx = topNodes.findIndex((item) => item.pos === pos);
    if (idx < 0) return;
    const swapIdx = direction === "up" ? idx - 1 : idx + 1;
    const swapTarget = topNodes[swapIdx];
    if (!swapTarget) return;

    const tr = state.tr;
    if (direction === "up") {
      tr.delete(pos, pos + node.nodeSize);
      tr.insert(swapTarget.pos, node);
    } else {
      const insertAfterPos = swapTarget.pos + swapTarget.size;
      tr.insert(insertAfterPos, node);
      tr.delete(pos, pos + node.nodeSize);
    }
    view.dispatch(tr);
  };

  const duplicateBlock = (): void => {
    if (!activeTarget) return;
    const { state, view } = editor;
    const node = state.doc.nodeAt(activeTarget.pos);
    if (!node) return;
    try {
      view.dispatch(state.tr.insert(activeTarget.pos + node.nodeSize, node.copy(node.content)));
    } catch {
      const topPos = resolveTopLevelPos(activeTarget.pos);
      const topNode = state.doc.nodeAt(topPos);
      if (topNode) {
        view.dispatch(state.tr.insert(topPos + topNode.nodeSize, topNode.copy(topNode.content)));
      }
    }
  };

  const copyBlockText = (): void => {
    if (!activeTarget) return;
    const node = editor.state.doc.nodeAt(activeTarget.pos);
    if (!node) return;
    const text = node.textContent.trim();
    if (text && typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(text);
    }
  };

  const deleteBlock = (): void => {
    if (!activeTarget) return;
    const { state, view } = editor;
    const node = state.doc.nodeAt(activeTarget.pos);
    if (!node) return;
    if (state.doc.childCount === 1 && activeTarget.pos === 0) {
      editor
        .chain()
        .focus()
        .deleteRange({ from: 0, to: node.nodeSize })
        .insertContentAt(0, { type: "paragraph" })
        .run();
      return;
    }
    try {
      view.dispatch(state.tr.delete(activeTarget.pos, activeTarget.pos + node.nodeSize));
    } catch {
      const topPos = resolveTopLevelPos(activeTarget.pos);
      const topNode = state.doc.nodeAt(topPos);
      if (topNode) {
        view.dispatch(state.tr.delete(topPos, topPos + topNode.nodeSize));
      }
    }
  };

  const turnBlockInto = (target: BlockTurnIntoTarget): void => {
    if (!activeTarget) return;
    convertArticleBlockAtPos(editor, activeTarget.pos, target);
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
          onClick={(e) => insertBlockAdjacentAndSlash(e.altKey ? "above" : "below")}
          size="icon-xs"
          title={`${t("editor.blockHandleInsertAria")} · ${t("editor.insertBlockAbove")}`}
          type="button"
          variant="ghost"
        >
          <AddIcon className="size-3.5" />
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
            <MenuPopup align="start">
            <div className="p-1.5 pb-1">
              <Input
                className="h-7 text-xs"
                onChange={(e) => setActionFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Escape") e.stopPropagation();
                }}
                placeholder={t("editor.filterActionsPlaceholder")}
                size="sm"
                value={actionFilter}
              />
            </div>
            {(() => {
              const q = actionFilter.trim().toLowerCase();
              const matches = (label: string, keywords: string) =>
                !q || label.toLowerCase().includes(q) || keywords.toLowerCase().includes(q);
              const showMoveUp = matches(t("editor.blockMoveUp"), "move up 上移");
              const showMoveDown = matches(t("editor.blockMoveDown"), "move down 下移");
              const showTurnInto =
                canTurnBlockInto && matches(t("editor.blockTurnInto"), "turn into heading list quote code callout toggle 转换");
              const showCallout = matches(t("editor.blockInsertCalloutBelow"), "callout alert 提示");
              const showToggle = matches(t("editor.blockInsertToggleBelow"), "toggle collapse 折叠");
              const showDuplicate = matches(t("editor.blockDuplicate"), "duplicate copy 复制");
              const showCopy = matches(t("editor.blockCopyLink"), "copy text 复制");
              const showExtract =
                Boolean(onExtractBlockToDocument) &&
                matches(t("editor.extractToDocument"), "extract split document 拆出 独立文档");
              const showDelete = matches(t("editor.blockDelete"), "delete remove 删除");
              const anyVisible =
                showMoveUp ||
                showMoveDown ||
                showTurnInto ||
                showCallout ||
                showToggle ||
                showDuplicate ||
                showCopy ||
                showExtract ||
                showDelete;

              if (!anyVisible) {
                return (
                  <div className="px-2.5 py-2 text-xs text-muted-foreground">
                    {t("editor.noMatchingActions")}
                  </div>
                );
              }

              return (
                <>
                  {showMoveUp && (
                    <MenuItem onClick={() => moveBlockDirection("up")}>
                      <ArrowUpIcon />
                      {t("editor.blockMoveUp")}
                    </MenuItem>
                  )}
                  {showMoveDown && (
                    <MenuItem onClick={() => moveBlockDirection("down")}>
                      <ArrowDownIcon />
                      {t("editor.blockMoveDown")}
                    </MenuItem>
                  )}
                  {(showMoveUp || showMoveDown) && <MenuSeparator />}
                  {showTurnInto ? (
                    <MenuSub>
                      <MenuSubTrigger>
                        <ParagraphIcon />
                        {t("editor.blockTurnInto")}
                      </MenuSubTrigger>
                      <MenuSubPopup>
                        <MenuItem onClick={() => turnBlockInto("paragraph")}>
                          <ParagraphIcon />
                          {t("editor.slashParagraph")}
                        </MenuItem>
                        <MenuItem onClick={() => turnBlockInto("h1")}>
                          <Heading1Icon />
                          {t("editor.slashHeading1")}
                        </MenuItem>
                        <MenuItem onClick={() => turnBlockInto("h2")}>
                          <Heading2Icon />
                          {t("editor.slashHeading2")}
                        </MenuItem>
                        <MenuItem onClick={() => turnBlockInto("h3")}>
                          <Heading3Icon />
                          {t("editor.slashHeading3")}
                        </MenuItem>
                        <MenuItem onClick={() => turnBlockInto("bullet")}>
                          <ListIcon />
                          {t("editor.slashBulletList")}
                        </MenuItem>
                        <MenuItem onClick={() => turnBlockInto("ordered")}>
                          <ListOrderedIcon />
                          {t("editor.slashOrderedList")}
                        </MenuItem>
                        <MenuItem onClick={() => turnBlockInto("task")}>
                          <CheckSquareIcon />
                          {t("editor.slashTaskList")}
                        </MenuItem>
                        <MenuItem onClick={() => turnBlockInto("blockquote")}>
                          <QuoteIcon />
                          {t("editor.blockquote")}
                        </MenuItem>
                        <MenuItem onClick={() => turnBlockInto("code")}>
                          <CodeIcon />
                          {t("editor.slashCodeBlock")}
                        </MenuItem>
                        <MenuItem onClick={() => turnBlockInto("callout")}>
                          <InfoCircleIcon />
                          {t("editor.slashCalloutNote")}
                        </MenuItem>
                        <MenuItem onClick={() => turnBlockInto("toggle")}>
                          <AltArrowRightIcon />
                          {t("editor.slashToggle")}
                        </MenuItem>
                      </MenuSubPopup>
                    </MenuSub>
                  ) : null}
                  {showCallout && (
                    <MenuItem
                      onClick={() => {
                        if (!activeTarget) return;
                        const node = editor.state.doc.nodeAt(activeTarget.pos);
                        if (!node) return;
                        const { insertPos } = resolveBlockInsertPos(activeTarget.pos, node);
                        editor
                          .chain()
                          .focus()
                          .insertContentAt(insertPos, {
                            type: "inkadeCallout",
                            attrs: { kind: "note" },
                            content: [{ type: "paragraph" }],
                          })
                          .run();
                      }}
                    >
                      <InfoCircleIcon />
                      {t("editor.blockInsertCalloutBelow")}
                    </MenuItem>
                  )}
                  {showToggle && (
                    <MenuItem
                      onClick={() => {
                        if (!activeTarget) return;
                        const node = editor.state.doc.nodeAt(activeTarget.pos);
                        if (!node) return;
                        const { insertPos } = resolveBlockInsertPos(activeTarget.pos, node);
                        editor
                          .chain()
                          .focus()
                          .insertContentAt(insertPos, {
                            type: "inkadeToggle",
                            attrs: { summary: "", open: true },
                            content: [{ type: "paragraph" }],
                          })
                          .run();
                      }}
                    >
                      <AltArrowRightIcon />
                      {t("editor.blockInsertToggleBelow")}
                    </MenuItem>
                  )}
                  {showDuplicate && (
                    <MenuItem onClick={duplicateBlock}>
                      <CopyIcon />
                      {t("editor.blockDuplicate")}
                    </MenuItem>
                  )}
                  {showCopy && (
                    <MenuItem onClick={copyBlockText}>
                      <CopyIcon />
                      {t("editor.blockCopyLink")}
                    </MenuItem>
                  )}
                  {showExtract && (
                    <MenuItem onClick={extractBlockToDocument}>
                      <ExportIcon />
                      {t("editor.extractToDocument")}
                    </MenuItem>
                  )}
                  {showDelete && (
                    <>
                      <MenuSeparator />
                      <MenuItem onClick={deleteBlock} variant="destructive">
                        <TrashBinMinimalisticIcon />
                        {t("editor.blockDelete")}
                      </MenuItem>
                    </>
                  )}
                </>
              );
            })()}
          </MenuPopup>
        </Menu>
        </div>
      </div>
    </DragHandle>
  );
}
