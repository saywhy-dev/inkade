import { Button, InlineCallout } from "@inkade/ui";
import { SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

export function DailyTemplateOfferBanner({
  state,
}: {
  readonly state: DailyWorkspaceState;
}): React.ReactElement | null {
  const {
    t,
    isReadOnly,
    showManualTemplateOffer,
    defaultDailyTemplate,
    dailyDoc,
    applyTemplateMutation,
    setDismissedTemplateDocIds,
  } = state;

  if (isReadOnly || !showManualTemplateOffer || !defaultDailyTemplate || !dailyDoc) return null;

  return (
    <InlineCallout
      className="shrink-0"
      actions={
        <>
          <Button
            disabled={applyTemplateMutation.isPending}
            onClick={() => applyTemplateMutation.mutate(defaultDailyTemplate.id)}
            size="xs"
            variant="secondary"
          >
            {t("daily.applyDefaultTemplate")}
          </Button>
          <Button
            onClick={() =>
              setDismissedTemplateDocIds((prev) => new Set(prev).add(dailyDoc.id))
            }
            size="xs"
            variant="ghost"
          >
            {t("outline.rolloverDismiss")}
          </Button>
        </>
      }
      icon={<SparklesIcon />}
      title={t("daily.templateBannerTitle", { name: defaultDailyTemplate.name })}
      tone="neutral"
    />
  );
}
