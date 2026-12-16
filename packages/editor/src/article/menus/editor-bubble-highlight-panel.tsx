"use client";

import type {
  AdeThreadBinding,
  CommentColor,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, EditorPopoverSurface, HostBrandIcon, Textarea } from "@inkade/ui";
import { AtSignIcon, EraserIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import {
  applyAgentMentionSelection,
  buildAgentMentionCandidates,
  buildStructuredCommentReplyPayload,
  detectAgentMentionTrigger,
} from "../../core/agent-mention.ts";
import { COMMENT_COLOR_SPECS } from "../../core/marginalia-colors.ts";

export interface BubbleHighlightPanelProps {
  readonly color: CommentColor;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly onCreateComment?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: CommentColor;
    readonly bodyMarkdown?: string | undefined;
    readonly mentionBindingId?: ThreadBindingId | undefined;
  }) => void) | undefined;
  readonly onColorChange: (color: CommentColor) => void;
  readonly onApply: (
    color: CommentColor,
    bodyMarkdown: string,
    mentionBindingId?: ThreadBindingId,
  ) => void;
  readonly onClear: () => void;
  readonly onClose: () => void;
}

const EMPTY_BINDINGS: readonly AdeThreadBinding[] = [];

function BubbleHighlightAgentMenu({
  candidates,
  onSelect,
}: {
  readonly candidates: readonly ReturnType<typeof buildAgentMentionCandidates>[number][];
  readonly onSelect: (candidate: ReturnType<typeof buildAgentMentionCandidates>[number]) => void;
}): React.ReactElement {
  return (
    <div className="flex flex-col gap-0.5 rounded-md border border-border bg-muted/40 p-1">
      {candidates.map((candidate) => (
        <button
          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1 text-left text-xs hover:bg-accent"
          key={candidate.bindingId}
          onClick={() => onSelect(candidate)}
          type="button"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <HostBrandIcon className="size-3.5 shrink-0" kind={candidate.adeKind} variant="mono" />
            <span className="truncate font-medium">@{candidate.label}</span>
          </span>
          <Badge size="sm" variant="outline">{candidate.adeKind}</Badge>
        </button>
      ))}
    </div>
  );
}

/**
 * Spacious two-row Linear-style highlight & entity-comment card:
 * supports 6 `CommentColor` swatches, clear action, full-width Markdown note, and
 * structured `@agent` mention selection when active bindings exist.
 */
export function BubbleHighlightPanel({
  color,
  bindings = EMPTY_BINDINGS,
  onCreateComment,
  onColorChange,
  onApply,
  onClear,
  onClose,
}: BubbleHighlightPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [note, setNote] = useState("");
  const [selectedBindingId, setSelectedBindingId] = useState<ThreadBindingId | null>(null);
  const [mentionPickerOpen, setMentionPickerOpen] = useState(false);

  const mentionCandidates = useMemo(() => buildAgentMentionCandidates(bindings), [bindings]);
  const activeTrigger = useMemo(() => detectAgentMentionTrigger(note), [note]);
  const filteredCandidates = useMemo(
    () => (activeTrigger ? buildAgentMentionCandidates(bindings, activeTrigger.query) : mentionCandidates),
    [activeTrigger, bindings, mentionCandidates],
  );
  const structured = useMemo(
    () =>
      buildStructuredCommentReplyPayload({
        bodyMarkdown: note,
        selectedBindingId,
        bindings,
      }),
    [bindings, note, selectedBindingId],
  );

  const submitNow = (chosenColor: CommentColor): void => {
    onApply(chosenColor, structured.bodyMarkdown, structured.mentionBindingId);
  };

  return (
    <EditorPopoverSurface
      className="w-[min(21rem,calc(100vw-2rem))] gap-2 p-2.5"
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
                submitNow(spec.color);
              }}
              type="button"
            />
          ))}
        </div>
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
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                onClose();
                return;
              }
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submitNow(color);
              }
            }}
            placeholder={t("reader.notePlaceholder")}
            rows={2}
            value={note}
          />
          {((activeTrigger && mentionCandidates.length > 0) || mentionPickerOpen) && (
            <BubbleHighlightAgentMenu
              candidates={filteredCandidates}
              onSelect={(candidate) => {
                if (activeTrigger) {
                  const applied = applyAgentMentionSelection({
                    draft: note,
                    trigger: activeTrigger,
                    candidate,
                  });
                  setNote(applied.nextDraft);
                  setSelectedBindingId(applied.mentionBindingId);
                } else {
                  const prefix = note && !note.endsWith(" ") ? `${note} ` : note;
                  setNote(`${prefix}@[${candidate.label}](binding:${candidate.bindingId}) `);
                  setSelectedBindingId(candidate.bindingId);
                }
                setMentionPickerOpen(false);
              }}
            />
          )}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground/80">
                {t("editor.bubbleHighlightSubmitHint")}
              </span>
              {mentionCandidates.length > 0 && (
                <Button
                  onClick={() => setMentionPickerOpen((prev) => !prev)}
                  size="xs"
                  type="button"
                  variant={mentionPickerOpen ? "secondary" : "ghost"}
                >
                  <AtSignIcon className="size-3" />
                  <span>{t("editor.agentMentionButtonLabel")}</span>
                </Button>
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
