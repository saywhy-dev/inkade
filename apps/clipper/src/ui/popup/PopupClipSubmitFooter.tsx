import { useInkadeTranslation } from "@inkade/i18n";
import { KbdChordGroup } from "@inkade/ui/composites";
import { Button } from "@inkade/ui/primitives";
import { BookmarkCheckIcon } from "@inkade/ui/icons";
import { useState } from "react";

export interface ExistingClipCompareInfo {
  readonly oldTitle: string;
  readonly oldTagsCount: number;
  readonly oldBodyLength: number;
  readonly newTitle: string;
  readonly newTagsCount: number;
  readonly newBodyLength: number;
}

export function PopupClipSubmitFooter({
  existingFound,
  isConfigured,
  submittingClip,
  compareInfo,
  onClipPage,
}: {
  readonly existingFound: boolean;
  readonly isConfigured: boolean;
  readonly submittingClip: boolean;
  readonly compareInfo?: ExistingClipCompareInfo | null | undefined;
  readonly onClipPage: (action: "create-new" | "update-body" | "update-meta") => void;
}) {
  const { t } = useInkadeTranslation();
  const [confirmingOverwrite, setConfirmingOverwrite] = useState(false);

  if (!existingFound) {
    return (
      <div className="flex items-center gap-2 pt-0.5">
        <Button
          className="flex-1"
          id="clip-primary-submit"
          disabled={!isConfigured}
          loading={submittingClip}
          onClick={() => onClipPage("create-new")}
          size="sm"
        >
          <BookmarkCheckIcon className="size-3.5" />
          <span>{submittingClip ? t("clipper.clippingPage") : t("clipper.clipPageBtn")}</span>
          {!submittingClip ? <KbdChordGroup chord="⌘+⏎" size="sm" /> : null}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 pt-0.5">
      <Button
        className="w-full"
        id="clip-update-meta-submit"
        disabled={!isConfigured}
        loading={submittingClip}
        onClick={() => onClipPage("update-meta")}
        size="sm"
      >
        <BookmarkCheckIcon className="size-3.5" />
        <span>
          {submittingClip ? t("clipper.clippingPage") : t("clipper.popupUpdateMetaDefaultBtn")}
        </span>
        {!submittingClip ? <KbdChordGroup chord="⌘+⏎" size="sm" /> : null}
      </Button>

      {confirmingOverwrite ? (
        <div
          className="flex flex-col gap-1.5 rounded-md border border-warning/40 bg-warning/10 p-2 text-[11px]"
          data-testid="popup-overwrite-compare"
        >
          <strong className="font-semibold text-foreground">
            {t("clipper.popupOverwriteCompareTitle")}
          </strong>
          {compareInfo ? (
            <span className="text-muted-foreground">
              {t("clipper.popupOverwriteCompareSummary", {
                oldTitle: compareInfo.oldTitle,
                oldTags: compareInfo.oldTagsCount,
                oldLen: compareInfo.oldBodyLength,
                newTitle: compareInfo.newTitle,
                newTags: compareInfo.newTagsCount,
                newLen: compareInfo.newBodyLength,
              })}
            </span>
          ) : (
            <span className="text-muted-foreground">{t("clipper.popupOverwriteWarning")}</span>
          )}
          <div className="flex items-center justify-end gap-1.5">
            <Button
              disabled={submittingClip}
              onClick={() => setConfirmingOverwrite(false)}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("clipper.popupOverwriteCancelBtn")}
            </Button>
            <Button
              disabled={!isConfigured}
              id="clip-update-submit"
              loading={submittingClip}
              onClick={() => {
                setConfirmingOverwrite(false);
                onClipPage("update-body");
              }}
              size="xs"
              type="button"
              variant="destructive"
            >
              {t("clipper.popupOverwriteConfirmBtn")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-1.5">
          <Button
            disabled={!isConfigured || submittingClip}
            onClick={() => setConfirmingOverwrite(true)}
            size="xs"
            type="button"
            variant="outline"
          >
            <span>{t("clipper.popupOverwriteExistingBtn")}</span>
          </Button>
          <Button
            disabled={!isConfigured || submittingClip}
            onClick={() => onClipPage("create-new")}
            size="xs"
            type="button"
            variant="outline"
          >
            <span>{t("clipper.saveAsNewClipBtn")}</span>
          </Button>
        </div>
      )}
    </div>
  );
}
