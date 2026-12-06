import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, GridDisclosure } from "@inkade/ui/primitives";
import { Book2Icon } from "@solar-icons/react/linear/book-2";
import { CropIcon } from "@solar-icons/react/linear/crop";
import { EyeIcon } from "@solar-icons/react/linear/eye";
import { CLIPPER_MESSAGES, type TabUiTriggerMessageType } from "../../shared/runtime-protocol.ts";

export function PopupClipPreviewHeader({
  metaSummary,
  showMarkdownPreview,
  markdownSnippet,
  onTogglePreview,
  onTriggerTabUi,
}: {
  readonly metaSummary: string;
  readonly showMarkdownPreview: boolean;
  readonly markdownSnippet: string;
  readonly onTogglePreview: () => void;
  readonly onTriggerTabUi: (messageType: TabUiTriggerMessageType) => void;
}) {
  const { t } = useInkadeTranslation();

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[11px] text-muted-foreground tabular-nums">
          {metaSummary}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            aria-label={t("clipper.previewMarkdownBtn")}
            aria-pressed={showMarkdownPreview}
            className={cn(
              showMarkdownPreview
                ? "border-foreground/30 bg-foreground/8 text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
            onClick={onTogglePreview}
            size="xs"
            variant="outline"
          >
            <EyeIcon className="size-3" />
            <span>{t("clipper.previewMarkdownBtn")}</span>
          </Button>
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
            <Book2Icon className="size-3" />
          </Button>
        </div>
      </div>

      <GridDisclosure open={showMarkdownPreview}>
        <pre className="m-0 max-h-28 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-muted/45 p-2 font-mono text-[11px] leading-relaxed text-foreground [scrollbar-gutter:stable]">
          {markdownSnippet}
        </pre>
      </GridDisclosure>
    </>
  );
}
