import type { Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { InlineCallout } from "@inkade/ui/composites";
import { Badge, Button, Card } from "@inkade/ui/primitives";
import { CLIP_MODES } from "../../shared/clipper-catalog.ts";
import type { OptionsCaptureSettings } from "./useOptionsController.ts";

export interface OptionsCapturePreviewCardProps {
  readonly capture: OptionsCaptureSettings;
  readonly matchedDefaultSpace: Space | undefined;
  readonly isDefaultSpaceInvalid: boolean;
  readonly onClearDefaultSpace: () => void;
}

export function OptionsCapturePreviewCard({
  capture,
  matchedDefaultSpace,
  isDefaultSpaceInvalid,
  onClearDefaultSpace,
}: OptionsCapturePreviewCardProps) {
  const { t } = useInkadeTranslation();

  const assetSummaryParts: string[] = [];
  if (capture.mirrorImages) {
    assetSummaryParts.push(t("clipper.optionsCapturePreviewMirrorOn"));
    if (capture.autoMirrorImagesAsync) {
      assetSummaryParts.push(t("clipper.optionsCapturePreviewMirrorAsync"));
    }
    if (capture.compressImagesToWebp) {
      assetSummaryParts.push(t("clipper.optionsCapturePreviewWebp"));
    }
  } else {
    assetSummaryParts.push(t("clipper.optionsCapturePreviewMirrorOff"));
  }
  if (capture.saveHtmlSnapshot) {
    assetSummaryParts.push(t("clipper.optionsCapturePreviewSnapshot"));
  }

  const clipModeLabel = t(
    CLIP_MODES.find((m) => m.id === capture.clipMode)?.labelKey ?? "clipper.clipModeClientDom",
  );

  let previewSpaceLabel = t("common.unspecified");
  if (isDefaultSpaceInvalid) {
    previewSpaceLabel = t("clipper.optionsCapturePreviewInvalidSpace");
  } else if (matchedDefaultSpace) {
    previewSpaceLabel = matchedDefaultSpace.name;
  } else if (capture.defaultSpaceId) {
    previewSpaceLabel = capture.defaultSpaceId;
  }

  return (
    <>
      <Card
        className="gap-2.5 rounded-xl border border-border bg-muted/25 p-3.5"
        data-testid="capture-next-save-preview"
      >
        <span className="text-xs font-semibold text-foreground">
          {t("clipper.optionsCapturePreviewTitle")}
        </span>
        <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2 lg:grid-cols-5">
          <div className="flex flex-col gap-0.5">
            <span className="text-[10.5px] text-muted-foreground">
              {t("clipper.optionsCapturePreviewSpace")}
            </span>
            <Badge
              className="w-fit max-w-full truncate"
              size="sm"
              variant={isDefaultSpaceInvalid ? "warning" : "secondary"}
            >
              {previewSpaceLabel}
            </Badge>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[10.5px] text-muted-foreground">
              {t("clipper.optionsCapturePreviewMode")}
            </span>
            <span className="truncate font-medium text-foreground">{clipModeLabel}</span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[10.5px] text-muted-foreground">
              {t("clipper.optionsCapturePreviewAssets")}
            </span>
            <span className="truncate font-medium text-foreground">
              {assetSummaryParts.join(" · ")}
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[10.5px] text-muted-foreground">
              {t("clipper.optionsCapturePreviewTags")}
            </span>
            <span className="truncate font-medium text-foreground">
              {capture.defaultTags.length > 0
                ? capture.defaultTags.map((tag) => `#${tag}`).join(" ")
                : t("clipper.optionsCapturePreviewNone")}
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[10.5px] text-muted-foreground">
              {t("clipper.optionsCapturePreviewDaily")}
            </span>
            <span className="truncate font-medium text-foreground">
              {capture.defaultAppendToDaily
                ? t("clipper.optionsCapturePreviewDailyOn")
                : t("clipper.optionsCapturePreviewDailyOff")}
            </span>
          </div>
        </div>
      </Card>

      {isDefaultSpaceInvalid ? (
        <InlineCallout
          actions={
            <Button onClick={onClearDefaultSpace} size="xs" type="button" variant="outline">
              {t("clipper.optionsDefaultSpaceClearBtn")}
            </Button>
          }
          role="alert"
          testId="invalid-default-space-warning"
          title={t("clipper.optionsDefaultSpaceInvalidTitle")}
          tone="warning"
        >
          {t("clipper.optionsDefaultSpaceInvalidDesc", { id: capture.defaultSpaceId })}
        </InlineCallout>
      ) : null}
    </>
  );
}
