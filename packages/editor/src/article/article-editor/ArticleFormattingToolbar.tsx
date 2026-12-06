"use client";

import type { DocumentKind } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  GlideHighlight,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Separator,
  Toolbar,
} from "@inkade/ui";
import { type Editor, useEditorState } from "@tiptap/react";
import { GalleryIcon } from "@solar-icons/react/linear/gallery";
import { LayoutFreeformIcon } from "@solar-icons/react/linear/layout-freeform";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import { MagicWand2Icon } from "@solar-icons/react/linear/magic-wand-2";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { TableIcon } from "@solar-icons/react/linear/table";
import type React from "react";
import { ARTICLE_BLOCK_TYPES, INLINE_MARK_ACTIONS } from "../../core/editor-actions.ts";
import { formatDocumentKindLabel } from "../../core/document-kind-labels.ts";
import type { MentionDocumentCandidate } from "../types.ts";

export interface ArticleFormattingToolbarProps {
  readonly editor: Editor;
  readonly borderless: boolean;
  readonly filteredDocs: readonly MentionDocumentCandidate[];
  readonly kindLabels?: Readonly<Record<DocumentKind, string>> | undefined;
  readonly templatesCount: number;
  readonly bindingsCount: number;
  readonly wikilinkOpen: boolean;
  readonly wikilinkFilter: string;
  readonly onWikilinkOpenChange: (open: boolean) => void;
  readonly onWikilinkFilterChange: (value: string) => void;
  readonly onInsertWikilink: (title: string) => void;
  readonly onOpenImageDialog: () => void;
  readonly onOpenTemplatePicker: () => void;
  readonly onOpenChipPicker: () => void;
  readonly onOpenAiMenu: () => void;
}

const HEADING_BLOCK_SPECS = ARTICLE_BLOCK_TYPES.filter((spec) => spec.toolbarGroup === "heading");
const FLOW_BLOCK_SPECS = ARTICLE_BLOCK_TYPES.filter((spec) => spec.toolbarGroup === "block");

export function ArticleFormattingToolbar({
  editor,
  borderless,
  filteredDocs,
  kindLabels,
  templatesCount,
  bindingsCount,
  wikilinkOpen,
  wikilinkFilter,
  onWikilinkOpenChange,
  onWikilinkFilterChange,
  onInsertWikilink,
  onOpenImageDialog,
  onOpenTemplatePicker,
  onOpenChipPicker,
  onOpenAiMenu,
}: ArticleFormattingToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const activeState = useEditorState({
    editor,
    selector: (ctx) => ({
      bold: ctx.editor.isActive("bold"),
      italic: ctx.editor.isActive("italic"),
      underline: ctx.editor.isActive("underline"),
      strike: ctx.editor.isActive("strike"),
      code: ctx.editor.isActive("code"),
      h1: ctx.editor.isActive("heading", { level: 1 }),
      h2: ctx.editor.isActive("heading", { level: 2 }),
      h3: ctx.editor.isActive("heading", { level: 3 }),
      bullet: ctx.editor.isActive("bulletList"),
      ordered: ctx.editor.isActive("orderedList"),
      task: ctx.editor.isActive("taskList"),
      blockquote: ctx.editor.isActive("blockquote"),
      codeBlock: ctx.editor.isActive("codeBlock"),
    }),
  });

  const isBlockSpecActive = (target: (typeof ARTICLE_BLOCK_TYPES)[number]["target"]): boolean => {
    switch (target) {
      case "h1":
        return activeState.h1;
      case "h2":
        return activeState.h2;
      case "h3":
        return activeState.h3;
      case "bullet":
        return activeState.bullet;
      case "ordered":
        return activeState.ordered;
      case "task":
        return activeState.task;
      case "blockquote":
        return activeState.blockquote;
      case "code":
        return activeState.codeBlock;
      default:
        return false;
    }
  };

  return (
    <Toolbar
      className={cn(
        "not-typeset sticky top-0 z-[var(--z-sticky)] mb-2 flex min-h-9 flex-wrap items-center gap-1 border-b border-[var(--inkade-divider)] bg-background/95 py-1.5 backdrop-blur-xs",
        borderless ? "px-0" : "px-3",
      )}
      data-testid="editor-static-toolbar"
    >
      {INLINE_MARK_ACTIONS.map((action) => {
        const Icon = action.icon;
        return (
          <Button
            aria-label={t(action.labelKey)}
            key={action.id}
            onClick={() => action.toggle(editor)}
            size="icon-xs"
            type="button"
            variant={activeState[action.id] ? "secondary" : "ghost"}
          >
            <Icon />
          </Button>
        );
      })}

      <Separator className="mx-1 h-4" orientation="vertical" />

      {HEADING_BLOCK_SPECS.map((spec) => {
        const Icon = spec.toolbarIcon ?? spec.icon;
        return (
          <Button
            aria-label={t(spec.toolbarLabelKey ?? spec.menuLabelKey)}
            key={spec.target}
            onClick={() => spec.toggleFromToolbar(editor)}
            size="icon-xs"
            type="button"
            variant={isBlockSpecActive(spec.target) ? "secondary" : "ghost"}
          >
            <Icon />
          </Button>
        );
      })}

      <Separator className="mx-1 h-4" orientation="vertical" />

      {FLOW_BLOCK_SPECS.map((spec) => {
        const Icon = spec.toolbarIcon ?? spec.icon;
        return (
          <Button
            aria-label={t(spec.toolbarLabelKey ?? spec.menuLabelKey)}
            key={spec.target}
            onClick={() => spec.toggleFromToolbar(editor)}
            size="icon-xs"
            type="button"
            variant={isBlockSpecActive(spec.target) ? "secondary" : "ghost"}
          >
            <Icon />
          </Button>
        );
      })}

      <Button
        aria-label={t("editor.slashImage")}
        onClick={onOpenImageDialog}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <GalleryIcon />
      </Button>
      <Button
        aria-label={t("editor.insertTable")}
        onClick={() =>
          editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
        }
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <TableIcon />
      </Button>

      <Separator className="mx-1 h-4" orientation="vertical" />

      <Popover onOpenChange={onWikilinkOpenChange} open={wikilinkOpen}>
        <PopoverTrigger render={<Button size="xs" type="button" variant="ghost" />}>
          <LinkMinimalistic2Icon />
          {t("editor.insertWikilink")}
        </PopoverTrigger>
        <PopoverPopup align="start" className="w-72" viewportClassName="gap-2 p-2.5">
          <Input
            autoFocus
            onChange={(e) => onWikilinkFilterChange(e.target.value)}
            placeholder={t("editor.filterWorkspaceDocs")}
            size="sm"
            value={wikilinkFilter}
          />
          <div className="max-h-48 overflow-y-auto [scrollbar-gutter:stable]">
            {filteredDocs.length === 0 ? (
              <span className="block px-2 py-2 text-xs text-muted-foreground">
                {t("editor.noMatchingDocs")}
              </span>
            ) : (
              <GlideHighlight
                className="flex flex-col gap-0.5"
                highlightClassName="rounded-[var(--radius-menu-item)] bg-accent"
                mode="pointer"
              >
                {filteredDocs.map((item) => (
                  <button
                    className="relative z-10 flex w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent in-data-[glide-visible=true]:hover:bg-transparent"
                    data-glide-item
                    key={item.id}
                    onClick={() => onInsertWikilink(item.title)}
                    type="button"
                  >
                    <span className="truncate">{item.title}</span>
                    <Badge size="sm" variant="outline">
                      {kindLabels?.[item.kind] ?? formatDocumentKindLabel(item.kind, t)}
                    </Badge>
                  </button>
                ))}
              </GlideHighlight>
            )}
          </div>
        </PopoverPopup>
      </Popover>

      {templatesCount > 0 && (
        <Button onClick={onOpenTemplatePicker} size="xs" type="button" variant="ghost">
          <LayoutFreeformIcon />
          {t("editor.slashTemplate")}
        </Button>
      )}

      {bindingsCount > 0 && (
        <Button onClick={onOpenChipPicker} size="xs" type="button" variant="ghost">
          <SparklesIcon />
          {t("editor.embedThread")}
        </Button>
      )}

      <Button onClick={onOpenAiMenu} size="xs" type="button" variant="ghost">
        <MagicWand2Icon />
        <span>{t("editor.bubbleAiRewrite")}</span>
      </Button>
    </Toolbar>
  );
}
