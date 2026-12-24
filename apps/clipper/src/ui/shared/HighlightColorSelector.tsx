import { COMMENT_COLOR_SPECS, type CommentColor } from "@inkade/core/clipper-lite";
import { useInkadeTranslation } from "@inkade/i18n";
import { ColorSwatchPicker } from "@inkade/ui/primitives";
import { getHighlightColorLabel } from "./clipper-ui-helpers.ts";

export interface HighlightColorSelectorProps {
  readonly value: CommentColor;
  readonly onChange: (color: CommentColor) => void;
  readonly variant?: "labeled" | "compact" | undefined;
  readonly disabled?: boolean | undefined;
}

export function HighlightColorSelector({
  value,
  onChange,
  variant = "labeled",
  disabled = false,
}: HighlightColorSelectorProps) {
  const { t } = useInkadeTranslation();
  const options = COMMENT_COLOR_SPECS.map((spec) => ({
    value: spec.color,
    label: getHighlightColorLabel(t, spec.color),
    swatchClassName: spec.swatchClass,
    dataColor: spec.color,
  }));

  return (
    <ColorSwatchPicker
      ariaLabel={t("clipper.highlightColorLabel")}
      disabled={disabled}
      layout={variant === "compact" ? "dots" : "labeled"}
      onChange={onChange}
      options={options}
      size="sm"
      value={value}
    />
  );
}
