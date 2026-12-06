import { ACCENT_PRESETS, type AccentPreset, DOCUMENT_KINDS, type DocumentKind } from "@inkade/core";
import { SPACE_COLOR_NAMES, type SpaceColorName } from "@inkade/ui";
import {
  getDocumentKindLabels,
  getPermissionLabels,
  type ShellTranslateFn,
} from "../../features/shell/document-kind-ui-registry.ts";

export interface OptionDescriptor<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly description?: string | undefined;
}

export function getSpaceColorLabels(t: ShellTranslateFn): Readonly<Record<SpaceColorName, string>> {
  return {
    indigo: t("common.spaceColorIndigo"),
    blue: t("common.spaceColorBlue"),
    teal: t("common.spaceColorTeal"),
    emerald: t("common.spaceColorEmerald"),
    amber: t("common.spaceColorAmber"),
    orange: t("common.spaceColorOrange"),
    rose: t("common.spaceColorRose"),
    pink: t("common.spaceColorPink"),
    violet: t("common.spaceColorViolet"),
    slate: t("common.spaceColorSlate"),
  };
}

export function getSpaceColorOptions(
  t: ShellTranslateFn,
): readonly OptionDescriptor<SpaceColorName>[] {
  const labels = getSpaceColorLabels(t);
  return SPACE_COLOR_NAMES.map((value) => ({
    value,
    label: labels[value],
  }));
}

export function getAccentLabels(
  t: ShellTranslateFn,
  variant: "short" | "command" = "short",
): Readonly<Record<AccentPreset, string>> {
  if (variant === "command") {
    return {
      indigo: t("command.accentIndigoLabel"),
      sage: t("command.accentSageLabel"),
      terracotta: t("command.accentTerracottaLabel"),
      mono: t("command.accentMonoLabel"),
    };
  }
  return {
    indigo: t("common.accentIndigo"),
    sage: t("common.accentSage"),
    terracotta: t("common.accentTerracotta"),
    mono: t("common.accentMono"),
  };
}

export function getAccentOptions(
  t: ShellTranslateFn,
  variant: "short" | "command" = "short",
): readonly OptionDescriptor<AccentPreset>[] {
  const labels = getAccentLabels(t, variant);
  return ACCENT_PRESETS.map((value) => ({ value, label: labels[value] }));
}

export function getDocumentKindOptions(
  t: ShellTranslateFn,
  variant: "short" | "detailed" = "detailed",
): readonly OptionDescriptor<DocumentKind>[] {
  const labels = getDocumentKindLabels(t, variant);
  return DOCUMENT_KINDS.map((kind) => ({ value: kind, label: labels[kind] }));
}

export { getDocumentKindLabels, getPermissionLabels };
