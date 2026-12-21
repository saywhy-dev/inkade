"use client";

import { asDocumentId, resolveDocumentDisplayTitle } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, EditorPopoverSurface, Input, isImeReactKeyEvent } from "@inkade/ui";
import { type Editor, useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { CheckIcon, CopyIcon, ExternalLinkIcon, PencilIcon, UnlinkIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useCopyFeedback } from "../../core/editor-formatters.ts";
import { useEditorSurface } from "../../core/editor-surface-context.tsx";
import { normalizeExternalUrl, parseInternalDocumentHref } from "../../core/url-utils.ts";
import {
  BUBBLE_MENU_PLUGIN_KEYS,
  dispatchBubbleMenuMeta,
  isEditorDragging,
  shouldAllowFloatingMenuFocus,
  useEditorBubblePortalScope,
  useEditorScrollTarget,
  useInstantBubbleScrollSync,
} from "./floating-menu-helpers.ts";

export interface LinkBubblePopoverProps {
  readonly editor: Editor;
  readonly disabled?: boolean | undefined;
}

export function LinkBubblePopover({
  editor,
  disabled = false,
}: LinkBubblePopoverProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { onOpenDocument, workspaceDocs } = useEditorSurface();
  const [editing, setEditing] = useState(false);
  const [hrefDraft, setHrefDraft] = useState("");
  const [hrefError, setHrefError] = useState<string | null>(null);
  const { copied, copyText } = useCopyFeedback(1400);

  const href = useEditorState({
    editor,
    selector: (ctx) => String(ctx.editor.getAttributes("link").href ?? ""),
  });
  const scrollTarget = useEditorScrollTarget(editor);
  const { scopeAttrs, appendToBody } = useEditorBubblePortalScope(editor);
  const { className: sepiaClassName, ...portalDataAttrs } = scopeAttrs;
  useInstantBubbleScrollSync(editor, BUBBLE_MENU_PLUGIN_KEYS.link, scrollTarget, !disabled);

  useEffect(() => {
    if (!disabled) return;
    dispatchBubbleMenuMeta(editor, BUBBLE_MENU_PLUGIN_KEYS.link, "hide");
  }, [disabled, editor]);

  const handleBubbleHide = useCallback(() => {
    setEditing(false);
  }, []);

  const bubbleOptions = useMemo(
    () => ({
      strategy: "fixed" as const,
      placement: "bottom-start" as const,
      offset: 6,
      flip: true,
      shift: { padding: 12 },
      ...(scrollTarget ? { scrollTarget } : {}),
      onHide: handleBubbleHide,
    }),
    [handleBubbleHide, scrollTarget],
  );

  const shouldShowBubble = useCallback(
    ({
      editor: ed,
      state,
    }: {
      readonly editor: Editor;
      readonly state: Editor["state"];
    }) => {
      if (disabled || !ed.isEditable || isEditorDragging(ed)) return false;
      return state.selection.empty && ed.isActive("link");
    },
    [disabled],
  );

  const internalDocId = href ? parseInternalDocumentHref(href) : null;
  const matchedInternalDoc = useMemo(
    () => (internalDocId ? workspaceDocs.find((d) => d.id === internalDocId) : undefined),
    [internalDocId, workspaceDocs],
  );
  const internalDocLabel = matchedInternalDoc
    ? resolveDocumentDisplayTitle(matchedInternalDoc, t("common.untitled"))
    : href;

  const handleApplyLink = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = hrefDraft.trim();
    if (trimmed) {
      const clean = normalizeExternalUrl(trimmed);
      if (!clean) {
        setHrefError(t("validation.urlInvalid"));
        return;
      }
      editor.chain().focus().extendMarkRange("link").setLink({ href: clean }).run();
    } else {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
    }
    setHrefError(null);
    setEditing(false);
  };

  return (
    <BubbleMenu
      {...portalDataAttrs}
      appendTo={appendToBody}
      className={cn("top-0 left-0 z-[var(--z-popup)]", sepiaClassName)}
      editor={editor}
      options={bubbleOptions}
      pluginKey={BUBBLE_MENU_PLUGIN_KEYS.link}
      resizeDelay={0}
      shouldShow={shouldShowBubble}
      updateDelay={24}
    >
      <EditorPopoverSurface
        className="gap-1 bg-popover/98 px-2 py-1 backdrop-blur-md"
        data-slot="editor-link-popover"
        data-testid="editor-link-popover"
        density="toolbar"
        onMouseDown={(e) => {
          if (!shouldAllowFloatingMenuFocus(e.target)) {
            e.preventDefault();
          }
        }}
      >
        {editing ? (
          <form
            className="flex flex-col gap-1"
            noValidate
            onSubmit={handleApplyLink}
          >
            <div className="flex items-center gap-1.5">
              <Input
                autoFocus
                className="w-56 max-w-[56vw] text-xs"
                onChange={(e) => {
                  setHrefDraft(e.target.value);
                  if (hrefError) setHrefError(null);
                }}
                onKeyDown={(e) => {
                  if (isImeReactKeyEvent(e)) return;
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setEditing(false);
                  }
                }}
                placeholder={t("editor.bubbleLinkPlaceholder")}
                size="sm"
                value={hrefDraft}
              />
              <Button size="sm" type="submit">
                {t("editor.bubbleApplyLink")}
              </Button>
            </div>
            {hrefError && (
              <p className="text-xs text-destructive-text">{hrefError}</p>
            )}
          </form>
        ) : internalDocId ? (
          <>
            <Badge className="shrink-0" size="sm" variant="secondary">
              {t("editor.internalDocBadge")}
            </Badge>
            <button
              className="max-w-52 cursor-pointer truncate px-1 text-left text-xs font-medium text-primary hover:underline"
              onClick={() => onOpenDocument?.(asDocumentId(internalDocId))}
              type="button"
            >
              {internalDocLabel}
            </button>
            <Button
              aria-label={t("editor.openInternalDoc")}
              disabled={!onOpenDocument}
              onClick={() => onOpenDocument?.(asDocumentId(internalDocId))}
              size="icon-xs"
              title={t("editor.openInternalDoc")}
              type="button"
              variant="ghost"
            >
              <ExternalLinkIcon className="size-3.5" />
            </Button>
            <Button
              aria-label={t("editor.copyInternalDocLink")}
              onClick={() => void copyText(href)}
              size="icon-xs"
              title={t("editor.copyInternalDocLink")}
              type="button"
              variant="ghost"
            >
              {copied ? <CheckIcon className="size-3.5 text-success-text" /> : <CopyIcon className="size-3.5" />}
            </Button>
            <Button
              aria-label={t("editor.linkEditAria")}
              onClick={() => {
                setHrefDraft(href);
                setHrefError(null);
                setEditing(true);
              }}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <PencilIcon className="size-3.5" />
            </Button>
            <Button
              aria-label={t("editor.bubbleRemoveLink")}
              onClick={() => editor.chain().focus().extendMarkRange("link").unsetLink().run()}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <UnlinkIcon className="size-3.5 text-destructive-text" />
            </Button>
          </>
        ) : (
          <>
            <a
              className="max-w-52 truncate px-1 text-xs font-medium text-primary hover:underline"
              href={href}
              rel="noreferrer noopener"
              target="_blank"
            >
              {href}
            </a>
            <Button
              aria-label={t("editor.linkOpenAria")}
              nativeButton={false}
              render={<a href={href} rel="noreferrer noopener" target="_blank" />}
              size="icon-xs"
              variant="ghost"
            >
              <ExternalLinkIcon className="size-3.5" />
            </Button>
            <Button
              aria-label={t("editor.linkCopyAria")}
              onClick={() => void copyText(href)}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              {copied ? <CheckIcon className="size-3.5 text-success-text" /> : <CopyIcon className="size-3.5" />}
            </Button>
            <Button
              aria-label={t("editor.linkEditAria")}
              onClick={() => {
                setHrefDraft(href);
                setHrefError(null);
                setEditing(true);
              }}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <PencilIcon className="size-3.5" />
            </Button>
            <Button
              aria-label={t("editor.bubbleRemoveLink")}
              onClick={() => editor.chain().focus().extendMarkRange("link").unsetLink().run()}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <UnlinkIcon className="size-3.5 text-destructive-text" />
            </Button>
          </>
        )}
      </EditorPopoverSurface>
    </BubbleMenu>
  );
}
