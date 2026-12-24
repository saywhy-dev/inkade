import { COMMENT_COLOR_SPECS, type CommentColor } from "@inkade/core/clipper-lite";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import { HIGHLIGHT_COLOR_LABEL_KEYS } from "../shared/clipper-catalog.ts";

export interface HighlightColorDotsProps {
  readonly activeColor?: CommentColor | undefined;
  readonly disabled?: boolean | undefined;
  readonly markPressed?: boolean | undefined;
  readonly onSelect: (color: CommentColor) => void;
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
      {COMMENT_COLOR_SPECS.map((spec) => {
        const color = spec.color;
        const labelKey = HIGHLIGHT_COLOR_LABEL_KEYS[color];
        const isActive = markPressed && activeColor === color;
        return (
          <button
            aria-label={t(labelKey)}
            {...(markPressed ? { "aria-pressed": isActive } : {})}
            className={`ink-dot-btn ${color}${isActive ? " active" : ""}`}
            disabled={disabled}
            key={color}
            onClick={() => onSelect(color)}
            title={t(labelKey)}
            type="button"
          />
        );
      })}
    </>
  );
}
