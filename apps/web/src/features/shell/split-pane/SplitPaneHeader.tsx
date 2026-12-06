import type { DocumentId, DocumentSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, OptionalSelect, type SelectOption } from "@inkade/ui";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { TransferHorizontalIcon } from "@solar-icons/react/linear/transfer-horizontal";
import type React from "react";

export function resolveSplitPickerOptions(options: {
  readonly secondaryDocs: readonly DocumentSummary[];
  readonly activeSplitDoc: Pick<DocumentSummary, "id" | "title"> | undefined;
  readonly primaryDocumentId: DocumentId | null;
}): readonly SelectOption<DocumentId>[] {
  const topDocs = options.secondaryDocs.slice(0, 60);
  const needsPinnedActive =
    options.activeSplitDoc &&
    options.activeSplitDoc.id !== options.primaryDocumentId &&
    !topDocs.some((d) => d.id === options.activeSplitDoc?.id);
  const docs = needsPinnedActive
    ? [options.activeSplitDoc, ...options.secondaryDocs.slice(0, 59)]
    : topDocs;
  return docs.map((d) => ({ value: d.id, label: d.title }));
}

export interface SplitPaneHeaderProps {
  readonly splitMode: "doc" | "daily";
  readonly splitDocId: DocumentId | null;
  readonly isPrimaryDailyToday: boolean;
  readonly dailyDocTitle: string | undefined;
  readonly pickerOptions: readonly SelectOption<DocumentId>[];
  readonly activeSwapTargetDocId: DocumentId | undefined;
  readonly onChangeSplitMode: (mode: "doc" | "daily") => void;
  readonly onChangeSplitDocId: (docId: DocumentId | null) => void;
  readonly onSwapPrimary: () => void;
  readonly onClose: () => void;
}

export function SplitPaneHeader({
  splitMode,
  splitDocId,
  isPrimaryDailyToday,
  dailyDocTitle,
  pickerOptions,
  activeSwapTargetDocId,
  onChangeSplitMode,
  onChangeSplitDocId,
  onSwapPrimary,
  onClose,
}: SplitPaneHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex h-[var(--inkade-subheader-h)] shrink-0 items-center justify-between gap-2 border-b border-[var(--inkade-divider)] bg-muted/30 px-3">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <Button
          disabled={isPrimaryDailyToday}
          onClick={() => onChangeSplitMode("daily")}
          size="xs"
          variant={splitMode === "daily" ? "secondary" : "ghost"}
        >
          <CalendarIcon />
          {t("document.splitPaneTodayDaily")}
        </Button>

        <OptionalSelect<DocumentId>
          ariaLabel={t("splitView.switchTargetPlaceholder")}
          className="min-w-0 flex-1"
          emptyLabel={
            splitMode === "daily"
              ? (dailyDocTitle ?? t("document.splitPaneTodayDaily"))
              : t("splitView.switchTargetPlaceholder")
          }
          onValueChange={(nextDocId) => {
            if (nextDocId) {
              onChangeSplitDocId(nextDocId);
              onChangeSplitMode("doc");
            } else {
              onChangeSplitDocId(null);
              if (!isPrimaryDailyToday) {
                onChangeSplitMode("daily");
              }
            }
          }}
          options={pickerOptions}
          size="sm"
          value={splitMode === "doc" ? splitDocId : null}
        />
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        {activeSwapTargetDocId ? (
          <Button
            aria-label={t("splitView.swapPanes")}
            onClick={onSwapPrimary}
            size="icon-xs"
            title={t("splitView.swapPanes")}
            variant="ghost"
          >
            <TransferHorizontalIcon />
          </Button>
        ) : null}

        <Button
          aria-label={t("splitView.closeSplit")}
          onClick={onClose}
          size="icon-xs"
          title={t("splitView.closeSplit")}
          variant="ghost"
        >
          <CloseIcon />
        </Button>
      </div>
    </div>
  );
}
