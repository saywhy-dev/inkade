import type { DocumentKind } from "@inkade/core";
import type { InkadeTranslate } from "./editor-formatters.ts";

/**
 * Localized label map shared across article triggers, composer menus, hover cards, and view blocks.
 */
export function getDocumentKindLabelMap(t: InkadeTranslate): Readonly<Record<DocumentKind, string>> {
  return {
    outline: t("common.kindOutline"),
    article: t("common.kindArticle"),
    clip: t("common.kindClip"),
  };
}

export function formatDocumentKindLabel(kind: string, t: InkadeTranslate): string {
  if (kind === "outline") return t("common.kindOutline");
  if (kind === "clip") return t("common.kindClip");
  return t("common.kindArticle");
}
