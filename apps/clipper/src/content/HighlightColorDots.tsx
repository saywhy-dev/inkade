import type { HighlightColor } from "@inkade/core/clipper-lite";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import { HIGHLIGHT_COLORS } from "../shared/clipper-catalog.ts";

export interface HighlightColorDotsProps {
  readonly activeColor?: HighlightColor | undefined;
  readonly disabled?: boolean | undefined;
  readonly markPressed?: boolean | undefined;
  readonly onSelect: (color: HighlightColor) => void;
}

export function HighlightColorDots({
  activeColor,
  disabled = false,
  markPressed = false,
  onSelect,
}: HighlightColorDotsProps) {
  const { t } = useInkadeTranslation();

  return (
    <>
      {HIGHLIGHT_COLORS.map((color) => {
        const isActive = markPressed && activeColor === color.id;
        return (
          <button
            aria-label={t(color.labelKey)}
            {...(markPressed ? { "aria-pressed": isActive } : {})}
            className={`ink-dot-btn ${color.id}${isActive ? " active" : ""}`}
            disabled={disabled}
            key={color.id}
            onClick={() => onSelect(color.id)}
            title={t(color.labelKey)}
            type="button"
          />
        );
      })}
    </>
  );
}
