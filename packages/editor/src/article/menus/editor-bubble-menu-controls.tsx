"use client";

import type { SelectionAnchor } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Separator,
  SigmaIcon,
} from "@inkade/ui";
import {
  BookOpenIcon,
  ChevronDownIcon,
  ExportIcon,
  HighlighterIcon,
  Link2Icon,
  ListCheckIcon,
  MoreHorizontalIcon,
  SparklesIcon,
  TextUnderlineIcon,
  WandIcon,
} from "@inkade/ui/icons";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { INLINE_MARK_ACTIONS } from "../../core/editor-actions.ts";
import { deriveExtractedDocTitle } from "../../core/editor-formatters.ts";
import type { PromoteChecklistToTaskHandler } from "../../core/task-embed-types.ts";
import { promoteChecklistItemToTask } from "../../task-embed/checklist-promote.ts";
import { CLOSED_BUBBLE_DRAWER, type BubbleDrawerState } from "./BubbleMenuDrawers.tsx";
import type { BubbleMenuEditorState } from "./use-bubble-menu-editor-state.ts";

const PRIMARY_BUBBLE_MARKS = INLINE_MARK_ACTIONS.filter((action) => action.id !== "underline");

function CrispStrikethroughGlyph(): React.ReactElement {
  return (
    <svg
      aria-hidden="true"
      className="size-3.5"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.9"
      viewBox="0 0 24 24"
    >
      <path d="M16 4H9a3 3 0 0 0-2.83 4" />
      <path d="M14 12a4 4 0 0 1 0 8H6" />
      <line x1="4" x2="20" y1="12" y2="12" />
    </svg>
  );
}

export interface BubbleMenuControlsProps {
  readonly editor: Editor;
  readonly drawerKind: BubbleDrawerState["kind"];
  readonly editorState: BubbleMenuEditorState;
  readonly currentBlockLabel: string;
  readonly setDrawer: React.Dispatch<React.SetStateAction<BubbleDrawerState>>;
  readonly onAskAgent?: ((anchor: SelectionAnchor) => void) | undefined;
  readonly onOpenAiMenu: () => void;
  readonly onOpenLookup?: (() => void) | undefined;
  readonly showAiShortcuts?: boolean | undefined;
  readonly onPromoteChecklistToTask?: PromoteChecklistToTaskHandler | undefined;
  readonly onExtractBlockToDocument?: ((payload: {
    readonly markdown: string;
    readonly titleHint: string;
    readonly replaceRange?: { readonly from: number; readonly to: number } | undefined;
  }) => void) | undefined;
}

/** `[AI ▾]` split menu: rewrite in place, or hand the selection to an agent thread. */
function BubbleMenuAiSection({
  editor,
  onAskAgent,
  onOpenAiMenu,
}: Pick<BubbleMenuControlsProps, "editor" | "onAskAgent" | "onOpenAiMenu">): React.ReactElement {
  const { t } = useInkadeTranslation();
  const aiButtonClass =
    "bg-primary/12 font-medium text-foreground hover:bg-primary/20 dark:bg-primary/20 dark:hover:bg-primary/28";

  if (!onAskAgent) {
    return (
      <Button
        className={aiButtonClass}
        onClick={onOpenAiMenu}
        size="xs"
        type="button"
        variant="ghost"
      >
        <WandIcon className="text-primary" />
        <span>{t("editor.bubbleAiRewrite")}</span>
      </Button>
    );
  }

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button className={`gap-1 px-2 ${aiButtonClass}`} size="xs" type="button" variant="ghost" />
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
  );
}

/** `⋯` overflow: underline, wrap the selection as inline math, extract it into a new document. */
function BubbleMenuOverflowSection({
  editor,
  onExtractBlockToDocument,
}: Pick<BubbleMenuControlsProps, "editor" | "onExtractBlockToDocument">): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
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
  );
}

/**
 * The 9-slot toolbar row: `[Block ▾] | [B] [I] [S] [</>] | [Link] [Highlight/Note] | [AI ▾] [⋯]`.
 */
export function BubbleMenuControls({
  editor,
  drawerKind,
  editorState,
  currentBlockLabel,
  setDrawer,
  onAskAgent,
  onOpenAiMenu,
  onOpenLookup,
  showAiShortcuts = true,
  onPromoteChecklistToTask,
  onExtractBlockToDocument,
}: BubbleMenuControlsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const handlePromoteChecklist = (): void => {
    if (!onPromoteChecklistToTask) return;
    void promoteChecklistItemToTask(editor, onPromoteChecklistToTask).catch(() => {
      /* intentional-fallback: caller handles task promotion error toast */
    });
  };
  return (
    <>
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
              {action.id === "strike" ? <CrispStrikethroughGlyph /> : <Icon />}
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
        aria-expanded={drawerKind === "highlight"}
        aria-label={t("editor.bubbleHighlightNoteAria")}
        onClick={() => {
          setDrawer((prev) =>
            prev.kind === "highlight" ? CLOSED_BUBBLE_DRAWER : { kind: "highlight" },
          );
        }}
        size="icon-xs"
        title={t("editor.bubbleHighlightNoteAria")}
        type="button"
        variant={editorState.highlight || drawerKind === "highlight" ? "secondary" : "ghost"}
      >
        <HighlighterIcon />
      </Button>

      <Separator className="mx-0.5 h-4" orientation="vertical" />

      {editorState.taskItem && onPromoteChecklistToTask ? (
        <Button
          aria-label={t("editor.inkadeTaskPromoteAria")}
          className="gap-1 px-1.5 text-xs font-medium"
          data-testid="bubble-promote-checklist-btn"
          onClick={handlePromoteChecklist}
          size="xs"
          title={t("editor.inkadeTaskPromoteAria")}
          type="button"
          variant="ghost"
        >
          <ListCheckIcon className="size-3.5 text-primary" />
          <span>{t("editor.inkadeTaskPromoteAction")}</span>
        </Button>
      ) : null}

      {showAiShortcuts && onOpenLookup ? (
        <Button
          aria-label={t("editor.inlineLookupAction")}
          className="gap-1 px-1.5 text-xs font-medium"
          data-testid="bubble-inline-lookup-btn"
          onClick={onOpenLookup}
          size="xs"
          title={t("editor.inlineLookupTitle")}
          type="button"
          variant="ghost"
        >
          <BookOpenIcon className="size-3.5 text-muted-foreground" />
          <span>{t("editor.inlineLookupAction")}</span>
        </Button>
      ) : null}

      {showAiShortcuts ? (
        <BubbleMenuAiSection
          editor={editor}
          onAskAgent={onAskAgent}
          onOpenAiMenu={onOpenAiMenu}
        />
      ) : null}
      <BubbleMenuOverflowSection
        editor={editor}
        onExtractBlockToDocument={onExtractBlockToDocument}
      />
    </>
  );
}
