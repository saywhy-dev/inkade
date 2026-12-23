import { useInkadeTranslation } from "@inkade/i18n";
import { Button, InlineCallout } from "@inkade/ui";
import { AlertTriangleIcon } from "@inkade/ui/icons";
import type React from "react";
import type { TrashPartialFailureState } from "./useTrashPageMutations.ts";

export interface TrashStatusBannersProps {
  readonly partialFailure: TrashPartialFailureState | null;
  readonly onRefreshAfterPartialFailure: () => void;
  readonly onDismissPartialFailure: () => void;
}

export function TrashStatusBanners({
  partialFailure,
  onRefreshAfterPartialFailure,
  onDismissPartialFailure,
}: TrashStatusBannersProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!partialFailure) return null;

  return (
    <div data-testid="trash-partial-failure-banner">
      <InlineCallout
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              onClick={onRefreshAfterPartialFailure}
              size="xs"
              type="button"
              variant="outline"
            >
              {t("trash.partialDeleteRefresh")}
            </Button>
            <Button
              onClick={onDismissPartialFailure}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("trash.partialDeleteDismiss")}
            </Button>
          </div>
        }
        icon={<AlertTriangleIcon />}
        role="alert"
        title={t("trash.partialDeleteTitle")}
        tone="warning"
      >
        <span>
          {t("trash.partialDeleteFailed", {
            deleted: partialFailure.deletedCount,
            remaining: partialFailure.remainingCount,
          })}
        </span>
        {partialFailure.sampleTitles.length > 0 ? (
          <span className="mt-1 block text-xs text-muted-foreground">
            {t("trash.partialDeleteSample", {
              titles: partialFailure.sampleTitles.join(", "),
            })}
          </span>
        ) : null}
      </InlineCallout>
    </div>
  );
}
