"use client";

import { HIGHLIGHT_COLOR_SPECS, type HighlightColor } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, EditorPopoverSurface, Textarea } from "@inkade/ui";
import { EraserIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";

export interface BubbleHighlightPanelProps {
  readonly color: HighlightColor;
  readonly onCreateHighlight?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: HighlightColor;
    readonly noteMarkdown?: string | undefined;
  }) => void) | undefined;
  readonly onColorChange: (color: HighlightColor) => void;
  readonly onApply: (color: HighlightColor, noteMarkdown: string) => void;
  readonly onClear: () => void;
  readonly onClose: () => void;
}

/**
 * Spacious two-row Linear-style highlight & marginalia note card:
 * top row holds color swatches and clear action; middle row gives the note textarea full width
 * (`w-[min(21rem,calc(100vw-2rem))]`) so placeholder copy never clips; bottom row aligns Submit.
 */
export function BubbleHighlightPanel({
  color,
  onCreateHighlight,
  onColorChange,
  onApply,
  onClear,
  onClose,
}: BubbleHighlightPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [note, setNote] = useState("");

  return (
    <EditorPopoverSurface
      className="w-[min(21rem,calc(100vw-2rem))] gap-2 p-2.5"
      data-slot="editor-bubble-highlight-panel"
      density="panel"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {HIGHLIGHT_COLOR_SPECS.map((spec) => (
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
                onApply(spec.color, note);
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
      {onCreateHighlight ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            onApply(color, note);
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
                onApply(color, note);
              }
            }}
            placeholder={t("reader.notePlaceholder")}
            rows={2}
            value={note}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground/80">
              {t("editor.bubbleHighlightSubmitHint")}
            </span>
            <Button size="xs" type="submit">
              {t("reader.saveNote")}
            </Button>
          </div>
        </form>
      ) : null}
    </EditorPopoverSurface>
  );
}
