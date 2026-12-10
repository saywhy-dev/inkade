"use client";

import { HIGHLIGHT_COLOR_SPECS, type HighlightColor } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, EditorPopoverSurface, Input, Separator } from "@inkade/ui";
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
 * Combined highlight/note panel: five color swatches, a clear action, and an optional one-line
 * note submitted with Enter. The note draft is panel-local, so closing the drawer resets it.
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
      className="w-[min(17rem,calc(100vw-3rem))] gap-1.5 p-2"
      data-slot="editor-bubble-highlight-panel"
      density="panel"
    >
      <div className="flex items-center gap-1.5">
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
        <Separator className="mx-0.5 h-3.5" orientation="vertical" />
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
          className="flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            onApply(color, note);
          }}
        >
          <Input
            aria-label={t("reader.addNote")}
            className="h-7 flex-1 text-xs"
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                onClose();
              }
            }}
            placeholder={t("reader.notePlaceholder")}
            size="sm"
            value={note}
          />
          <Button size="xs" type="submit">{t("reader.saveNote")}</Button>
        </form>
      ) : null}
    </EditorPopoverSurface>
  );
}
