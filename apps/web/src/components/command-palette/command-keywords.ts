import type { useInkadeTranslation } from "@inkade/i18n";

/** Locale-owned search synonyms for command-palette entries (see `cmdk.keyword*`). */
export type CommandKeywordKey =
  | "cmdk.keywordGraph"
  | "cmdk.keywordTheme"
  | "cmdk.keywordAccent"
  | "cmdk.keywordSkin"
  | "cmdk.keywordIconPack"
  | "cmdk.keywordIconPackAuto"
  | "cmdk.keywordMoveSpace"
  | "cmdk.keywordPin"
  | "cmdk.keywordLink"
  | "cmdk.keywordCopy"
  | "cmdk.keywordShare"
  | "cmdk.keywordExport"
  | "cmdk.keywordTrash"
  | "cmdk.keywordFind"
  | "cmdk.keywordReading"
  | "cmdk.keywordViewerContext"
  | "cmdk.keywordSyncBacklinks"
  | "cmdk.keywordAiPack";

/**
 * Splits a locale synonym list into searchable words. Source files never carry hardcoded
 * Chinese keywords; both catalogs stay symmetric so a command matches either language.
 */
export function commandKeywords(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  ...keys: readonly CommandKeywordKey[]
): string[] {
  return keys.flatMap((key) =>
    t(key)
      .split(",")
      .map((word) => word.trim())
      .filter((word) => word.length > 0),
  );
}
