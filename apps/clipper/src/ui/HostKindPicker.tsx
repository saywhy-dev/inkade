import {
  type AdeKind,
  DEFAULT_HOST_KIND,
  formatHostDisplayName,
  isNeutralHostKind,
  normalizeHostKind,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { HostKindPicker as SharedHostKindPicker } from "@inkade/ui/composites";
import React from "react";

const SUGGESTED_HOST_KINDS: readonly string[] = [
  "cursor",
  "claude-code",
  "codex",
  "opencode",
  "windsurf",
];

export interface HostKindPickerProps {
  readonly id: string;
  readonly customInputId: string;
  readonly value: AdeKind;
  readonly onChange: (next: AdeKind) => void;
}

/**
 * Clipper adapter over the shared domain-free HostKindPicker: supplies the neutral default,
 * common host presets, and arbitrary lowercase host slugs normalized via `@inkade/core`.
 */
export function HostKindPicker({
  id,
  customInputId,
  value,
  onChange,
}: HostKindPickerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const normalizedValue = isNeutralHostKind(value) ? DEFAULT_HOST_KIND : value;
  const displayLabel = isNeutralHostKind(normalizedValue)
    ? t("clipper.adeAny")
    : formatHostDisplayName(normalizedValue, t("clipper.adeAny"));
  const hasCustomNonSuggested =
    !isNeutralHostKind(normalizedValue) && !SUGGESTED_HOST_KINDS.includes(normalizedValue);

  const options = [
    {
      value: DEFAULT_HOST_KIND,
      label: t("clipper.adeAny"),
      dotTone: "neutral" as const,
    },
    ...SUGGESTED_HOST_KINDS.map((slug) => ({
      value: slug,
      label: formatHostDisplayName(slug, t("clipper.adeAny")),
      dotTone: "primary" as const,
    })),
    ...(hasCustomNonSuggested
      ? [
          {
            value: normalizedValue,
            label: displayLabel,
            dotTone: "primary" as const,
          },
        ]
      : []),
  ];

  return (
    <SharedHostKindPicker
      allowCustom
      customInputId={customInputId}
      customLabel={t("common.customHostLabel")}
      customPlaceholder={t("clipper.adeCustomPlaceholder")}
      customPrefillValue={isNeutralHostKind(normalizedValue) ? "" : normalizedValue}
      customSubmitLabel={t("common.confirm")}
      id={id}
      onChange={(next) => onChange(normalizeHostKind(next))}
      onSubmitCustom={(raw) => {
        onChange(raw.trim() ? normalizeHostKind(raw) : DEFAULT_HOST_KIND);
      }}
      options={options}
      size="sm"
      value={normalizedValue}
      variant="select"
    />
  );
}
