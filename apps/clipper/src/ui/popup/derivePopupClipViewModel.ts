import type { ExtractedArticle } from "@inkade/clipper-core/utils";
import { computeReadingStats, type ClipperTemplate } from "@inkade/core/clipper-lite";
import { findCatalogOption, CLIP_MODES } from "../../shared/clipper-catalog.ts";
import type { ClipExtractionMode } from "../../shared/storage/types.ts";
import type { ClipperTranslateFn } from "../shared/clipper-ui-helpers.ts";
import { localizeBuiltinTemplateName } from "../shared/template-display.ts";

const GENERIC_EXTRACTORS = new Set(["defuddle", "defuddle-full", "readability", "fallback", "dom"]);

export interface PopupClipViewModel {
  readonly clipModeLabel: string;
  readonly selectedTemplate: ClipperTemplate | undefined;
  readonly selectedTemplateLabel: string;
  readonly isAutoMatchedTemplate: boolean;
  readonly adapterName: string | null;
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
  const isAutoMatchedTemplate = Boolean(
    selectedTemplate && input.autoMatchedTemplateId === selectedTemplate.id,
  );
  let selectedTemplateLabel = "";
  if (selectedTemplate) {
    const localizedName = localizeBuiltinTemplateName(selectedTemplate.name, t);
    selectedTemplateLabel = isAutoMatchedTemplate
      ? t("clipper.templateAutoMatched", { name: localizedName })
      : localizedName;
  }

  const normalizedExtractor = input.extracted.extractor.trim().toLowerCase();
  const adapterName =
    normalizedExtractor && !GENERIC_EXTRACTORS.has(normalizedExtractor)
      ? input.extracted.extractor
      : null;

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

  const stats = computeReadingStats(input.extracted.markdown ?? "");
  const hasMarkdownStats = stats.words > 0;
  const wordCount = hasMarkdownStats ? stats.words : input.extracted.meta.wordCount;
  let readMinutes: number | null = null;
  if (hasMarkdownStats) {
    readMinutes = Math.max(1, stats.readingMinutes);
  } else if (typeof wordCount === "number" && wordCount > 0) {
    readMinutes = Math.max(1, Math.ceil(wordCount / 260));
  }

  const metaParts = [
    input.extracted.meta.domain,
    wordCount !== undefined ? t("clipper.wordCountMeta", { count: wordCount }) : null,
    readMinutes !== null ? t("clipper.popupMetaReadMinutes", { minutes: readMinutes }) : null,
    input.extracted.imageUrls.length > 0
      ? t(
          input.extracted.imageUrls.length === 1
            ? "clipper.imageCountMetaSingle"
            : "clipper.imageCountMeta",
          { count: input.extracted.imageUrls.length },
        )
      : null,
  ].filter(Boolean);

  return {
    clipModeLabel,
    selectedTemplate,
    selectedTemplateLabel,
    isAutoMatchedTemplate,
    adapterName,
    advancedSummary,
    metaSummary: metaParts.join(" · "),
  };
}
