import { useInkadeTranslation } from "@inkade/i18n";
import { SEMANTIC_HUES, SEMANTIC_PALETTE, cn, type SemanticHue } from "@inkade/ui";
import type React from "react";
import { getSpaceColorLabels } from "../../../components/shell/domain-labels.ts";

export interface TagColorSwatchPickerProps {
  readonly selectedColor: SemanticHue | null;
  readonly disabled: boolean;
  readonly onSelectColor: (next: SemanticHue | null) => void;
}

/**
 * 10-hue semantic palette swatch selector plus Auto reset for workspace tag customization.
 */
export function TagColorSwatchPicker({
  selectedColor,
  disabled,
  onSelectColor,
}: TagColorSwatchPickerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const colorLabels = getSpaceColorLabels(t);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-muted-foreground">
          {t("settings.tagColorLabel")}
        </span>
        <button
          aria-pressed={selectedColor === null}
          className={cn(
            "cursor-pointer rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors",
            selectedColor === null
              ? "border-primary bg-primary/10 text-primary"
              : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
          data-tag-color-auto="true"
          disabled={disabled}
          onClick={() => onSelectColor(null)}
          type="button"
        >
          {t("settings.tagColorAuto")}
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {SEMANTIC_HUES.map((hue) => {
          const isSelected = selectedColor === hue;
          return (
            <button
              aria-label={colorLabels[hue]}
              aria-pressed={isSelected}
              className={cn(
                "inline-flex size-6 cursor-pointer items-center justify-center rounded-full border transition-transform duration-[var(--duration-fast)]",
                isSelected
                  ? "scale-110 border-primary ring-2 ring-primary/40 ring-offset-1 ring-offset-background"
                  : "border-border/70 hover:scale-105",
              )}
              data-tag-color-swatch={hue}
              disabled={disabled}
              key={hue}
              onClick={() => onSelectColor(hue)}
              title={colorLabels[hue]}
              type="button"
            >
              <span
                aria-hidden="true"
                className={cn("size-4 rounded-full", SEMANTIC_PALETTE[hue].dotBg)}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}
