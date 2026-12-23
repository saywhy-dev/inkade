import { LazyRichMarkdownComposer } from "../shared/LazyEditor.tsx";
import { useInkadeTranslation } from "@inkade/i18n";
import { CloseIcon } from "@inkade/ui/icons";
import { Button } from "@inkade/ui/primitives";
import React from "react";
import { usePopupStore } from "../stores/popup-store.ts";

/**
 * Editable AI summary draft. It only exists after a successful enrichment run, so it stays
 * inside the details disclosure instead of pushing the 1-key clip button off screen.
 */
export function PopupAiSummarySection(): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { aiSummaryText, clipMode, setField } = usePopupStore();
  if (!aiSummaryText || clipMode === "server-ingest") return null;

  return (
    <div className="flex flex-col gap-1 rounded-md border border-border bg-muted/35 p-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-muted-foreground">
          {t("clipper.aiSummaryPreviewLabel")}
        </span>
        <Button
          aria-label={t("common.remove")}
          className="size-5 text-muted-foreground hover:text-foreground"
          onClick={() => setField("aiSummaryText", "")}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <CloseIcon className="size-3" />
        </Button>
      </div>
      <span className="text-[10.5px] leading-snug text-muted-foreground">
        {t("clipper.aiSummaryEditableHint")}
      </span>
      <LazyRichMarkdownComposer
        ariaLabel={t("clipper.aiSummaryPreviewLabel")}
        maxHeightClassName="max-h-28"
        minRows={2}
        onChange={(md) => setField("aiSummaryText", md)}
        preset="compact"
        value={aiSummaryText}
      />
    </div>
  );
}
