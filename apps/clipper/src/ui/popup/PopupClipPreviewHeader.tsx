import { useInkadeTranslation } from "@inkade/i18n";
import {
  BookOpenIcon,
  CropIcon,
  resolveSiteBrandByHostname,
  SiteBrandTile,
} from "@inkade/ui/icons";
import { Badge, Button } from "@inkade/ui/primitives";
import { CLIPPER_MESSAGES, type TabUiTriggerMessageType } from "../../shared/runtime-protocol.ts";

export function PopupClipPreviewHeader({
  pageUrl,
  metaSummary,
  adapterName,
  onTriggerTabUi,
}: {
  readonly pageUrl?: string | undefined;
  readonly metaSummary: string;
  readonly adapterName?: string | null | undefined;
  readonly onTriggerTabUi: (messageType: TabUiTriggerMessageType) => void;
}) {
  const { t } = useInkadeTranslation();
  const siteBrand = pageUrl ? resolveSiteBrandByHostname(pageUrl) : null;

  return (
    <div className="flex items-center justify-between gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {siteBrand ? <SiteBrandTile brand={siteBrand} size="xs" /> : null}
        {adapterName ? (
          <Badge className="shrink-0" size="sm" variant="secondary">
            {t("clipper.popupAdapterDetected", { adapter: adapterName })}
          </Badge>
        ) : null}
        <span
          className="truncate text-[11px] text-muted-foreground tabular-nums"
          title={metaSummary}
        >
          {metaSummary}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          aria-label={t("clipper.regionPickerBtn")}
          onClick={() => onTriggerTabUi(CLIPPER_MESSAGES.startRegionPicker)}
          size="icon-xs"
          title={t("clipper.regionPickerBtn")}
          variant="outline"
        >
          <CropIcon className="size-3" />
        </Button>
        <Button
          aria-label={t("clipper.readerViewBtn")}
          onClick={() => onTriggerTabUi(CLIPPER_MESSAGES.toggleReader)}
          size="icon-xs"
          title={t("clipper.readerViewBtn")}
          variant="outline"
        >
          <BookOpenIcon className="size-3" />
        </Button>
      </div>
    </div>
  );
}
