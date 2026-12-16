import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Kbd } from "@inkade/ui/primitives";
import { BookmarkCheckIcon } from "@inkade/ui/icons";

export function PopupClipSubmitFooter({
  existingFound,
  isConfigured,
  submittingClip,
  onClipPage,
}: {
  readonly existingFound: boolean;
  readonly isConfigured: boolean;
  readonly submittingClip: boolean;
  readonly onClipPage: (action: "create-new" | "update-body" | "update-meta") => void;
}) {
  const { t } = useInkadeTranslation();

  if (!existingFound) {
    return (
      <div className="flex items-center gap-2 pt-0.5">
        <Button
          className="flex-1"
          id="clip-primary-submit"
          disabled={!isConfigured || submittingClip}
          onClick={() => onClipPage("create-new")}
          size="sm"
        >
          <BookmarkCheckIcon className="size-3.5" />
          <span>{submittingClip ? t("clipper.clippingPage") : t("clipper.clipPageBtn")}</span>
          {!submittingClip ? <Kbd aria-hidden="true">⌘⏎</Kbd> : null}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 pt-0.5">
      <Button
        className="w-full"
        id="clip-update-submit"
        disabled={!isConfigured || submittingClip}
        onClick={() => onClipPage("update-body")}
        size="sm"
      >
        <BookmarkCheckIcon className="size-3.5" />
        <span>
          {submittingClip ? t("clipper.clippingPage") : t("clipper.updateExistingClipBtn")}
        </span>
        {!submittingClip ? <Kbd aria-hidden="true">⌘⏎</Kbd> : null}
      </Button>
      <span className="text-[10.5px] leading-snug text-muted-foreground">
        {t("clipper.popupOverwriteWarning")}
      </span>
      <div className="grid grid-cols-2 gap-1.5">
        <Button
          disabled={!isConfigured || submittingClip}
          onClick={() => onClipPage("update-meta")}
          size="xs"
          variant="outline"
        >
          <span>{t("clipper.updateMetadataOnlyBtn")}</span>
        </Button>
        <Button
          disabled={!isConfigured || submittingClip}
          onClick={() => onClipPage("create-new")}
          size="xs"
          variant="outline"
        >
          <span>{t("clipper.saveAsNewClipBtn")}</span>
        </Button>
      </div>
    </div>
  );
}
