"use client";

import type { HighlightColor, SelectionAnchor } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Separator,
  SigmaIcon,
} from "@inkade/ui";
import { type Editor, useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import {
  ChevronDownIcon,
  ExportIcon,
  HighlighterIcon,
  Link2Icon,
  MoreHorizontalIcon,
  PencilIcon,
  SparklesIcon,
  TextUnderlineIcon,
  WandIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { ARTICLE_BLOCK_TYPES, INLINE_MARK_ACTIONS } from "../../core/editor-actions.ts";
import { deriveExtractedDocTitle } from "../../core/editor-formatters.ts";
import { SelectionActionBar } from "../../core/SelectionActionBar.tsx";
import {
  BubbleMenuDrawer,
  CLOSED_BUBBLE_DRAWER,
  useSelectionBubbleController,
} from "./BubbleMenuDrawers.tsx";
import {
  BUBBLE_MENU_PLUGIN_KEYS,
  extractSelectionAnchorWithContext,
  useBubbleMenuPortalTarget,
  useEditorScrollTarget,
  useInstantBubbleScrollSync,
} from "./floating-menu-helpers.ts";

export interface EditorBubbleMenuProps {
  readonly editor: Editor;
  readonly disabled?: boolean | undefined;
  readonly onHighlightSelection?: ((input: { readonly quote: string; readonly color: HighlightColor }) => void) | undefined;
  readonly onCreateHighlight?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: HighlightColor;
    readonly noteMarkdown?: string | undefined;
  }) => void) | undefined;
  readonly onAskAgent?: ((anchor: SelectionAnchor) => void) | undefined;
  readonly onExtractBlockToDocument?: ((payload: {
    readonly markdown: string;
    readonly titleHint: string;
    readonly replaceRange?: { readonly from: number; readonly to: number } | undefined;
  }) => void) | undefined;
  readonly onOpenAiMenu: () => void;
}

const BUBBLE_LABEL_BLOCK_SPECS = ARTICLE_BLOCK_TYPES.filter(
  (spec) => spec.includeInBubbleTurn && spec.target !== "paragraph",
);

const PRIMARY_BUBBLE_MARKS = INLINE_MARK_ACTIONS.filter((a) => a.id !== "underline");

/**
 * Streamlined 9-slot floating selection toolbar (Linear-density):
 * `[Block ▾] | [B] [I] [S] [</>] | [Link] [Highlight/Note] | [AI ▾] [⋯]`
 * Secondary formatting (Underline, Inline Math, Extract-to-Doc) lives inside `⋯`.
 */
export function EditorBubbleMenu({
  editor,
  disabled = false,
  onHighlightSelection,
  onCreateHighlight,
  onAskAgent,
  onExtractBlockToDocument,
  onOpenAiMenu,
}: EditorBubbleMenuProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const scrollTarget = useEditorScrollTarget(editor);
  const bubbleMenuPortalTarget = useBubbleMenuPortalTarget(editor);
  useInstantBubbleScrollSync(editor, BUBBLE_MENU_PLUGIN_KEYS.selection, scrollTarget, !disabled);
  const { drawer, setDrawer, drawerKind, bubbleOptions, shouldShowBubble } =
    useSelectionBubbleController(editor, disabled, scrollTarget);

  const editorState = useEditorState({
    editor,
    selector: (ctx) => {
      const matchedSpec = BUBBLE_LABEL_BLOCK_SPECS.find((spec) => spec.isActive(ctx.editor));
      return {
        bold: ctx.editor.isActive("bold"),
        italic: ctx.editor.isActive("italic"),
        underline: ctx.editor.isActive("underline"),
        strike: ctx.editor.isActive("strike"),
        code: ctx.editor.isActive("code"),
        link: ctx.editor.isActive("link"),
        linkHref: String(ctx.editor.getAttributes("link").href ?? ""),
        highlight: ctx.editor.isActive("inkadeHighlight"),
        blockLabelKey: matchedSpec?.bubbleLabelKey ?? ("editor.bubbleTurnParagraph" as const),
      };
    },
  });

  const currentBlockLabel = t(editorState.blockLabelKey);

  const handleOpenNoteDrawer = (): void => {
    if (drawerKind === "note") {
      setDrawer(CLOSED_BUBBLE_DRAWER);
      return;
    }
    const anchor = extractSelectionAnchorWithContext(editor, " ");
    if (!anchor) return;
    setDrawer({
      kind: "note",
      quote: anchor.quote,
      prefixContext: anchor.prefixContext,
      suffixContext: anchor.suffixContext,
      color: "amber",
      draft: "",
    });
  };

  return (
    <BubbleMenu
      appendTo={bubbleMenuPortalTarget}
      className="top-0 left-0 z-[var(--z-popup)]"
      editor={editor}
      options={bubbleOptions}
      pluginKey={BUBBLE_MENU_PLUGIN_KEYS.selection}
      resizeDelay={0}
      shouldShow={shouldShowBubble}
      updateDelay={24}
    >
      <div
        className={cn("not-typeset relative z-[var(--z-popup)]", disabled && "hidden")}
        data-testid="editor-bubble-menu"
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).tagName !== "INPUT") e.preventDefault();
        }}
      >
        <SelectionActionBar
          drawer={
            <BubbleMenuDrawer
              drawer={drawer}
              editor={editor}
              hasActiveLink={editorState.link}
              onCreateHighlight={onCreateHighlight}
              onHighlightSelection={onHighlightSelection}
              setDrawer={setDrawer}
            />
          }
          drawerOpen={drawerKind !== "closed"}
          morphKey={`${currentBlockLabel}-${drawerKind}`}
          pillClassName="bg-popover/98 backdrop-blur-md"
        >
          <Button
            aria-expanded={drawerKind === "turn"}
            aria-label={t("editor.bubbleTurnIntoAria")}
            className="gap-1 px-1.5 text-xs font-medium"
            onClick={() =>
              setDrawer((prev) => (prev.kind === "turn" ? CLOSED_BUBBLE_DRAWER : { kind: "turn" }))
            }
            size="xs"
            type="button"
            variant={drawerKind === "turn" ? "secondary" : "ghost"}
          >
            <span className="max-w-20 truncate">{currentBlockLabel}</span>
            <ChevronDownIcon className="size-3 opacity-70" />
          </Button>

          <Separator className="mx-0.5 h-4" orientation="vertical" />

          {PRIMARY_BUBBLE_MARKS.map((action) => {
            const Icon = action.icon;
            return (
              <Button
                aria-label={t(action.labelKey)}
                key={action.id}
                onClick={() => action.toggle(editor)}
                size="icon-xs"
                type="button"
                variant={editorState[action.id] ? "secondary" : "ghost"}
              >
                <Icon />
              </Button>
            );
          })}

          <Separator className="mx-0.5 h-4" orientation="vertical" />

          <Button
            aria-label={t("editor.bubbleApplyLink")}
            onClick={() =>
              setDrawer((prev) =>
                prev.kind === "link"
                  ? CLOSED_BUBBLE_DRAWER
                  : { kind: "link", draft: editorState.linkHref, error: null },
              )
            }
            size="icon-xs"
            type="button"
            variant={editorState.link || drawerKind === "link" ? "secondary" : "ghost"}
          >
            <Link2Icon />
          </Button>

          <Button
            aria-label={t("editor.bubbleHighlight")}
            onClick={() =>
              setDrawer((prev) =>
                prev.kind === "highlight" ? CLOSED_BUBBLE_DRAWER : { kind: "highlight" },
              )
            }
            size="icon-xs"
            type="button"
            variant={editorState.highlight || drawerKind === "highlight" ? "secondary" : "ghost"}
          >
            <HighlighterIcon />
          </Button>

          {onCreateHighlight ? (
            <Button
              aria-label={t("reader.addNote")}
              onClick={handleOpenNoteDrawer}
              size="icon-xs"
              title={t("reader.addNote")}
              type="button"
              variant={drawerKind === "note" ? "secondary" : "ghost"}
            >
              <PencilIcon />
            </Button>
          ) : null}

          <Separator className="mx-0.5 h-4" orientation="vertical" />

          {onAskAgent ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    className="gap-1 bg-primary/12 px-2 font-medium text-foreground hover:bg-primary/20 dark:bg-primary/20 dark:hover:bg-primary/28"
                    size="xs"
                    type="button"
                    variant="ghost"
                  />
                }
              >
                <WandIcon className="size-3.5 text-primary" />
                <span>{t("editor.bubbleAiRewrite")}</span>
              </MenuTrigger>
              <MenuPopup align="end" sideOffset={6}>
                <MenuItem onClick={onOpenAiMenu}>
                  <WandIcon />
                  <span>{t("editor.bubbleAiRewrite")}</span>
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    const { from, to } = editor.state.selection;
                    const quote = editor.state.doc.textBetween(from, to, "\n").trim();
                    if (quote) onAskAgent({ quote });
                  }}
                >
                  <SparklesIcon />
                  <span>{t("editor.bubbleAskAde")}</span>
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : (
            <Button
              className="bg-primary/12 font-medium text-foreground hover:bg-primary/20 dark:bg-primary/20 dark:hover:bg-primary/28"
              onClick={onOpenAiMenu}
              size="xs"
              type="button"
              variant="ghost"
            >
              <WandIcon className="text-primary" />
              <span>{t("editor.bubbleAiRewrite")}</span>
            </Button>
          )}

          <Menu>
            <MenuTrigger
              render={
                <Button
                  aria-label={t("common.moreActions")}
                  size="icon-xs"
                  title={t("common.moreActions")}
                  type="button"
                  variant="ghost"
                />
              }
            >
              <MoreHorizontalIcon />
            </MenuTrigger>
            <MenuPopup align="end" sideOffset={6}>
              <MenuItem onClick={() => editor.chain().focus().toggleUnderline().run()}>
                <TextUnderlineIcon />
                <span>{t("editor.underline")}</span>
              </MenuItem>
              <MenuItem
                onClick={() => {
                  const { from, to } = editor.state.selection;
                  const selected = editor.state.doc.textBetween(from, to, " ").trim();
                  if (!selected) return;
                  editor
                    .chain()
                    .focus()
                    .deleteRange({ from, to })
                    .insertContent({ type: "inkadeInlineMath", attrs: { latex: selected } })
                    .run();
                }}
              >
                <SigmaIcon />
                <span>{t("editor.bubbleInlineMathAria")}</span>
              </MenuItem>
              {onExtractBlockToDocument ? (
                <>
                  <MenuSeparator />
                  <MenuItem
                    onClick={() => {
                      const { from, to } = editor.state.selection;
                      const quote = editor.state.doc.textBetween(from, to, "\n").trim();
                      if (quote) {
                        onExtractBlockToDocument({
                          markdown: quote,
                          titleHint: deriveExtractedDocTitle(quote),
                          replaceRange: { from, to },
                        });
                      }
                    }}
                  >
                    <ExportIcon />
                    <span>{t("editor.contextExtractSelection")}</span>
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        </SelectionActionBar>
      </div>
    </BubbleMenu>
  );
}
