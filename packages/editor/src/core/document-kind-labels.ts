import { DOCUMENT_KINDS } from "@inkade/core/pure";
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

export function formatDocumentKindLabel(kind: DocumentKind, t: InkadeTranslate): string {
  if (kind === DOCUMENT_KINDS.byKey.Outline) return t("common.kindOutline");
  if (kind === DOCUMENT_KINDS.byKey.Clip) return t("common.kindClip");
  return t("common.kindArticle");
}
