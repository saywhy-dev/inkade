import type { ExtractedArticle } from "@inkade/clipper-core/extractor";
import type { ClipperTemplate } from "@inkade/core";
import { findCatalogOption, CLIP_MODES } from "../../shared/clipper-catalog.ts";
import type { ClipExtractionMode } from "../../shared/storage/types.ts";
import type { ClipperTranslateFn } from "../shared/clipper-ui-helpers.ts";

export interface PopupClipViewModel {
  readonly clipModeLabel: string;
  readonly selectedTemplateLabel: string;
  readonly advancedSummary: string;
  readonly metaSummary: string;
}

export function derivePopupClipViewModel(
  input: {
    readonly clipMode: ClipExtractionMode;
    readonly extracted: ExtractedArticle;
    readonly templates: readonly ClipperTemplate[];
    readonly selectedTemplateId: string;
    readonly autoMatchedTemplateId: string;
    readonly mirrorImages: boolean;
    readonly saveSnapshot: boolean;
    readonly appendToDaily: boolean;
  },
  t: ClipperTranslateFn,
): PopupClipViewModel {
  const clipModeOpt = findCatalogOption(CLIP_MODES, input.clipMode);
  const clipModeLabel = t(clipModeOpt.labelKey);

  const selectedTemplate = input.templates.find((tpl) => tpl.id === input.selectedTemplateId);
  const selectedTemplateLabel = selectedTemplate
    ? input.autoMatchedTemplateId === selectedTemplate.id
      ? t("clipper.templateAutoMatched", { name: selectedTemplate.name })
      : selectedTemplate.name
    : "";

  const advancedSummary = [
    input.clipMode === "server-ingest"
      ? t("clipper.popupAdvancedServerShort")
      : t("clipper.popupAdvancedDomShort"),
    input.mirrorImages ? t("clipper.popupAdvancedMirrorShort") : null,
    input.saveSnapshot ? t("clipper.popupAdvancedSnapshotShort") : null,
    input.appendToDaily ? t("clipper.popupAdvancedDailyShort") : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const metaParts = [
    input.extracted.meta.domain,
    input.extracted.meta.wordCount !== undefined
      ? t("clipper.wordCountMeta", { count: input.extracted.meta.wordCount })
      : null,
    input.extracted.imageUrls.length > 0
      ? t("clipper.imageCountMeta", { count: input.extracted.imageUrls.length })
      : null,
  ].filter(Boolean);

  return {
    clipModeLabel,
    selectedTemplateLabel,
    advancedSummary,
    metaSummary: metaParts.join(" · "),
  };
}
