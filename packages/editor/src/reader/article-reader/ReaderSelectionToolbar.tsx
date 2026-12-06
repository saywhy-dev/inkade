"use client";

import type { HighlightColor, SelectionAnchor } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ChatSquarePlusIcon } from "@solar-icons/react/linear/chat-square-plus";
import { CopyIcon } from "@solar-icons/react/linear/copy";
import { Pen2Icon } from "@solar-icons/react/linear/pen-2";
import { QuoteIcon } from "@solar-icons/react/linear/quote";
import type React from "react";
import { Button, cn, EditorPopoverSurface, Input } from "@inkade/ui";
import { HIGHLIGHT_COLOR_SWATCHES } from "../../core/MarginaliaOverlay.tsx";
import { SelectionActionBar } from "../../core/SelectionActionBar.tsx";
import {
  formatReaderBlockquoteExcerpt,
  type SelectionOverlayState,
} from "./reader-utils.ts";

const HIGHLIGHT_COLOR_LABEL_KEYS: Readonly<
  Record<
    HighlightColor,
    "reader.highlightAmber" | "reader.highlightEmerald" | "reader.highlightBlue" | "reader.highlightRose"
  >
> = {
  amber: "reader.highlightAmber",
  emerald: "reader.highlightEmerald",
  blue: "reader.highlightBlue",
  rose: "reader.highlightRose",
};

const HIGHLIGHT_COLOR_ENTRIES = Object.entries(HIGHLIGHT_COLOR_SWATCHES) as ReadonlyArray<
  readonly [HighlightColor, (typeof HIGHLIGHT_COLOR_SWATCHES)[HighlightColor]]
>;

export interface ReaderSelectionToolbarProps {
  readonly docTitle: string;
  readonly overlayState: NonNullable<SelectionOverlayState>;
  readonly onToggleComposer: () => void;
  readonly onNoteInputChange: (value: string) => void;
  readonly onNoteColorChange: (color: HighlightColor) => void;
  readonly onClose: () => void;
  readonly onCreateHighlight?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: HighlightColor;
    readonly noteMarkdown?: string;
  }) => void) | undefined;
  readonly onAskAgent?: ((anchor: SelectionAnchor) => void) | undefined;
  readonly onExcerptToDaily?: ((anchor: SelectionAnchor, markdownQuote: string) => void) | undefined;
  readonly onCopyQuote: (anchor: SelectionAnchor) => void;
}

export function ReaderSelectionToolbar({
  docTitle,
  overlayState,
  onToggleComposer,
  onNoteInputChange,
  onNoteColorChange,
  onClose,
  onCreateHighlight,
  onAskAgent,
  onExcerptToDaily,
  onCopyQuote,
}: ReaderSelectionToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isComposerOpen = overlayState.mode === "composer";
  const noteColor: HighlightColor = isComposerOpen ? overlayState.noteColor : "amber";
  const noteInput = isComposerOpen ? overlayState.noteInput : "";

  return (
    <div
      className="absolute z-[var(--z-popup)]"
      data-inkade-ui-overlay="true"
      style={{ top: `${overlayState.top}px`, left: `${overlayState.left}px` }}
    >
      <SelectionActionBar
        drawer={
          onCreateHighlight ? (
            <EditorPopoverSurface
              as="form"
              className="w-80"
              density="panel"
              key={isComposerOpen ? "reader-note-open" : "reader-note-closed"}
              onSubmit={(e) => {
                e.preventDefault();
                onCreateHighlight({
                  quote: overlayState.anchor.quote,
                  prefixContext: overlayState.prefixContext,
                  suffixContext: overlayState.suffixContext,
                  color: noteColor,
                  noteMarkdown: noteInput.trim(),
                });
                onClose();
              }}
            >
              <div className="flex items-center gap-1.5">
                {HIGHLIGHT_COLOR_ENTRIES.map(([color, swatch]) => (
                  <button
                    aria-label={t(HIGHLIGHT_COLOR_LABEL_KEYS[color])}
                    className={cn(
                      "size-4 cursor-pointer rounded-full border",
                      swatch.dotClass,
                      noteColor === color && "ring-2 ring-foreground/50 ring-offset-1",
                    )}
                    key={color}
                    onClick={() => onNoteColorChange(color)}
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
                    onClose();
                  }
                }}
                placeholder={t("reader.notePlaceholder")}
                size="sm"
                value={noteInput}
              />
              <div className="flex justify-end gap-1.5">
                <Button onClick={onClose} size="xs" type="button" variant="ghost">
                  {t("common.cancel")}
                </Button>
                <Button size="xs" type="submit">
                  {t("reader.saveNote")}
                </Button>
              </div>
            </EditorPopoverSurface>
          ) : undefined
        }
        drawerOpen={Boolean(isComposerOpen && onCreateHighlight)}
        morphKey={isComposerOpen ? "note" : "bar"}
        pillClassName="px-1.5"
        shape="pill"
      >
        {onCreateHighlight && (
          <>
            {HIGHLIGHT_COLOR_ENTRIES.map(([color, swatch]) => (
              <button
                aria-label={t(HIGHLIGHT_COLOR_LABEL_KEYS[color])}
                className={cn(
                  "mx-0.5 size-4 cursor-pointer rounded-full border transition-transform hover:scale-110 active:scale-95",
                  swatch.dotClass,
                )}
                key={color}
                onClick={() => {
                  onCreateHighlight({
                    quote: overlayState.anchor.quote,
                    prefixContext: overlayState.prefixContext,
                    suffixContext: overlayState.suffixContext,
                    color,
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
              <Pen2Icon />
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
            <ChatSquarePlusIcon />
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
