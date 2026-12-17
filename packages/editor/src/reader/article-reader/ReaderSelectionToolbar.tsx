"use client";

import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  CommentColor,
  SelectionAnchor,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ChatPlusIcon, CopyIcon, PencilIcon, QuoteIcon } from "@inkade/ui/icons";
import type React from "react";
import { Button, cn, EditorPopoverSurface, Input } from "@inkade/ui";
import { COMMENT_COLOR_SPECS } from "../../core/marginalia-colors.ts";
import {
  AgentMentionInlineMenu,
  AgentMentionPickerTriggerButton,
  AgentMentionSelectedPill,
} from "../../core/MarginaliaReplyParts.tsx";
import { SelectionActionBar } from "../../core/SelectionActionBar.tsx";
import { useAgentMentionComposer } from "../../core/useAgentMentionComposer.ts";
import {
  ARTICLE_READER_OVERLAY_OWNER_ID,
  formatReaderBlockquoteExcerpt,
  type SelectionOverlayState,
} from "./reader-utils.ts";

export interface ReaderSelectionToolbarProps {
  readonly docTitle: string;
  readonly overlayOwnerId?: string | undefined;
  readonly overlayState: NonNullable<SelectionOverlayState>;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly onlineBridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly onToggleComposer: () => void;
  readonly onNoteInputChange: (value: string) => void;
  readonly onNoteColorChange: (color: CommentColor) => void;
  readonly onClose: () => void;
  readonly onCreateComment?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: CommentColor;
    readonly bodyMarkdown?: string;
    readonly mentionBindingId?: ThreadBindingId | undefined;
  }) => void) | undefined;
  readonly onAskAgent?: ((anchor: SelectionAnchor) => void) | undefined;
  readonly onExcerptToDaily?: ((anchor: SelectionAnchor, markdownQuote: string) => void) | undefined;
  readonly onCopyQuote: (anchor: SelectionAnchor) => void;
}

export function ReaderSelectionToolbar({
  docTitle,
  overlayOwnerId,
  overlayState,
  bindings = [],
  onlineBridgeSessions = [],
  onToggleComposer,
  onNoteInputChange,
  onNoteColorChange,
  onClose,
  onCreateComment,
  onAskAgent,
  onExcerptToDaily,
  onCopyQuote,
}: ReaderSelectionToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isComposerOpen = overlayState.mode === "composer";
  const noteColor: CommentColor = isComposerOpen ? overlayState.noteColor : "amber";
  const noteInput = isComposerOpen ? overlayState.noteInput : "";
  const {
    mentionCandidates,
    filteredMentionCandidates,
    selectedMentionCandidate,
    structuredPayload,
    mentionPickerOpen,
    setMentionPickerOpen,
    showMentionMenu,
    handleSelectMentionCandidate,
    clearMentionSelection,
  } = useAgentMentionComposer({
    draft: noteInput,
    onDraftChange: onNoteInputChange,
    bindings,
    onlineBridgeSessions,
  });

  return (
    <div
      className="absolute z-[var(--z-popup)]"
      data-inkade-overlay-owner={overlayOwnerId ?? ARTICLE_READER_OVERLAY_OWNER_ID}
      data-inkade-ui-overlay="true"
      style={{ top: `${overlayState.top}px`, left: `${overlayState.left}px` }}
    >
      <SelectionActionBar
        drawer={
          onCreateComment ? (
            <EditorPopoverSurface
              as="form"
              className="w-80"
              data-inkade-overlay-owner={overlayOwnerId ?? ARTICLE_READER_OVERLAY_OWNER_ID}
              density="panel"
              key={isComposerOpen ? "reader-note-open" : "reader-note-closed"}
              onSubmit={(e) => {
                e.preventDefault();
                onCreateComment({
                  quote: overlayState.anchor.quote,
                  prefixContext: overlayState.prefixContext,
                  suffixContext: overlayState.suffixContext,
                  color: noteColor,
                  bodyMarkdown: structuredPayload.bodyMarkdown.trim(),
                  ...(structuredPayload.mentionBindingId
                    ? { mentionBindingId: structuredPayload.mentionBindingId }
                    : {}),
                });
                clearMentionSelection();
                onClose();
              }}
            >
              <div className="flex items-center gap-1.5">
                {COMMENT_COLOR_SPECS.map((spec) => (
                  <button
                    aria-label={t(spec.i18nKey)}
                    className={cn(
                      "size-4 cursor-pointer rounded-full border",
                      spec.dotClass,
                      noteColor === spec.color && "ring-2 ring-foreground/50 ring-offset-1",
                    )}
                    key={spec.color}
                    onClick={() => onNoteColorChange(spec.color)}
                    type="button"
                  />
                ))}
              </div>
              <Input
                autoFocus={isComposerOpen}
                onChange={(e) => onNoteInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    clearMentionSelection();
                    onClose();
                  }
                }}
                placeholder={t("reader.notePlaceholder")}
                size="sm"
                value={noteInput}
              />
              {showMentionMenu && (
                <AgentMentionInlineMenu
                  candidates={filteredMentionCandidates}
                  onSelectCandidate={handleSelectMentionCandidate}
                />
              )}
              {selectedMentionCandidate && (
                <AgentMentionSelectedPill
                  candidate={selectedMentionCandidate}
                  onClear={clearMentionSelection}
                />
              )}
              <div className="flex items-center justify-between gap-1.5">
                <div>
                  {mentionCandidates.length > 0 && (
                    <AgentMentionPickerTriggerButton
                      onToggle={() => setMentionPickerOpen((prev) => !prev)}
                      open={mentionPickerOpen}
                    />
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    onClick={() => {
                      clearMentionSelection();
                      onClose();
                    }}
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    {t("common.cancel")}
                  </Button>
                  <Button size="xs" type="submit">
                    {t("reader.saveNote")}
                  </Button>
                </div>
              </div>
            </EditorPopoverSurface>
          ) : undefined
        }
        drawerOpen={Boolean(isComposerOpen && onCreateComment)}
        morphKey={isComposerOpen ? "note" : "bar"}
        pillClassName="px-1.5"
        shape="pill"
      >
        {onCreateComment && (
          <>
            {COMMENT_COLOR_SPECS.map((spec) => (
              <button
                aria-label={t(spec.i18nKey)}
                className={cn(
                  "mx-0.5 size-4 cursor-pointer rounded-full border transition-transform hover:scale-110 active:scale-95",
                  spec.dotClass,
                )}
                key={spec.color}
                onClick={() => {
                  onCreateComment({
                    quote: overlayState.anchor.quote,
                    prefixContext: overlayState.prefixContext,
                    suffixContext: overlayState.suffixContext,
                    color: spec.color,
                  });
                  onClose();
                }}
                type="button"
              />
            ))}
            <Button
              className="rounded-full"
              onClick={onToggleComposer}
              size="xs"
              variant="ghost"
            >
              <PencilIcon />
              {t("reader.addNote")}
            </Button>
            <span aria-hidden className="mx-1 h-4 w-px bg-border" />
          </>
        )}

        {onAskAgent && (
          <Button
            className="rounded-full"
            onClick={() => {
              onAskAgent(overlayState.anchor);
              onClose();
            }}
            size="xs"
            variant="default"
          >
            <ChatPlusIcon />
            {t("reader.askAgent")}
          </Button>
        )}
        {onExcerptToDaily && (
          <Button
            className="rounded-full"
            onClick={() => {
              onExcerptToDaily(
                overlayState.anchor,
                formatReaderBlockquoteExcerpt(docTitle, overlayState.anchor, "inline"),
              );
              onClose();
            }}
            size="xs"
            variant="ghost"
          >
            <QuoteIcon />
            {t("reader.excerptToDaily")}
          </Button>
        )}
        <Button
          className="rounded-full"
          onClick={() => onCopyQuote(overlayState.anchor)}
          size="xs"
          variant="ghost"
        >
          <CopyIcon />
          {t("reader.copyQuote")}
        </Button>
      </SelectionActionBar>
    </div>
  );
}
