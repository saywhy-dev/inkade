"use client";

import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  CommentColor,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, EditorPopoverSurface, isImeReactKeyEvent, Textarea } from "@inkade/ui";
import { EraserIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import {
  AgentMentionInlineMenu,
  AgentMentionPickerTriggerButton,
  AgentMentionSelectedPill,
} from "../../core/MarginaliaReplyParts.tsx";
import { useAgentMentionComposer } from "../../core/useAgentMentionComposer.ts";
import { COMMENT_COLOR_SPECS } from "../../core/marginalia-colors.ts";

export interface BubbleHighlightPanelProps {
  readonly color: CommentColor;
  readonly note?: string | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly onlineBridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly overlayOwnerId?: string | undefined;
  readonly submitOnColorClick?: boolean | undefined;
  readonly onCreateComment?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: CommentColor;
    readonly bodyMarkdown?: string;
    readonly mentionBindingId?: ThreadBindingId | undefined;
  }) => void) | undefined;
  readonly onColorChange: (color: CommentColor) => void;
  readonly onNoteChange?: ((value: string) => void) | undefined;
  readonly onApply: (
    color: CommentColor,
    bodyMarkdown: string,
    mentionBindingId?: ThreadBindingId,
  ) => void;
  readonly onClear?: (() => void) | undefined;
  readonly onClose: () => void;
}

const EMPTY_BINDINGS: readonly AdeThreadBinding[] = [];
const EMPTY_BRIDGE_SESSIONS: readonly BridgeSessionRecord[] = [];

/**
 * Spacious two-row Linear-style highlight & entity-comment card:
 * supports 6 `CommentColor` swatches, optional clear action, full-width Markdown note, and
 * structured `@agent` mention selection when active bindings/sessions exist.
 */
export function BubbleHighlightPanel({
  color,
  note,
  bindings = EMPTY_BINDINGS,
  onlineBridgeSessions = EMPTY_BRIDGE_SESSIONS,
  overlayOwnerId,
  submitOnColorClick = true,
  onCreateComment,
  onColorChange,
  onNoteChange,
  onApply,
  onClear,
  onClose,
}: BubbleHighlightPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [internalNote, setInternalNote] = useState("");
  const currentNote = note ?? internalNote;
  const handleNoteChange = onNoteChange ?? setInternalNote;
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
    draft: currentNote,
    onDraftChange: handleNoteChange,
    bindings,
    onlineBridgeSessions,
  });

  const submitNow = (chosenColor: CommentColor): void => {
    onApply(chosenColor, structuredPayload.bodyMarkdown, structuredPayload.mentionBindingId);
    clearMentionSelection();
  };

  return (
    <EditorPopoverSurface
      className="w-[min(21rem,calc(100vw-2rem))] gap-2 p-2.5"
      data-inkade-overlay-owner={overlayOwnerId}
      data-slot="editor-bubble-highlight-panel"
      density="panel"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {COMMENT_COLOR_SPECS.map((spec) => (
            <button
              aria-label={t(spec.i18nKey)}
              aria-pressed={color === spec.color}
              className={cn(
                "size-4 cursor-pointer rounded-full border border-black/10 transition-transform hover:scale-110 dark:border-white/15",
                spec.swatchClass,
                color === spec.color && "outline-2 outline-offset-1 outline-foreground/60",
              )}
              key={spec.color}
              onClick={() => {
                onColorChange(spec.color);
                if (submitOnColorClick) {
                  submitNow(spec.color);
                }
              }}
              type="button"
            />
          ))}
        </div>
        {onClear ? (
          <Button
            aria-label={t("editor.bubbleHighlightClear")}
            onClick={onClear}
            size="icon-xs"
            title={t("editor.bubbleHighlightClear")}
            type="button"
            variant="ghost"
          >
            <EraserIcon className="size-3.5" />
          </Button>
        ) : null}
      </div>
      {onCreateComment ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            submitNow(color);
          }}
        >
          <Textarea
            aria-label={t("reader.addNote")}
            autoFocus
            className="min-h-[3.25rem] max-h-28 w-full resize-none text-xs leading-relaxed"
            onChange={(event) => handleNoteChange(event.target.value)}
            onKeyDown={(event) => {
              if (isImeReactKeyEvent(event)) return;
              if (event.key === "Escape") {
                event.preventDefault();
                onClose();
                return;
              }
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submitNow(color);
              }
            }}
            placeholder={t("reader.notePlaceholder")}
            rows={2}
            value={currentNote}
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
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground/80">
                {t("editor.bubbleHighlightSubmitHint")}
              </span>
              {mentionCandidates.length > 0 && (
                <AgentMentionPickerTriggerButton
                  onToggle={() => setMentionPickerOpen((prev) => !prev)}
                  open={mentionPickerOpen}
                />
              )}
            </div>
            <Button size="xs" type="submit">
              {t("reader.saveNote")}
            </Button>
          </div>
        </form>
      ) : null}
    </EditorPopoverSurface>
  );
}
