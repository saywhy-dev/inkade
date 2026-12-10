import { Button, InlineCallout } from "@inkade/ui";
import { ArrowRightIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

export function DailyTemplateOfferBanner({
  state,
}: {
  readonly state: DailyWorkspaceState;
}): React.ReactElement | null {
  const {
    t,
    showManualTemplateOffer,
    defaultDailyTemplate,
    dailyDoc,
    applyTemplateMutation,
    setDismissedTemplateDocIds,
  } = state;

  if (!showManualTemplateOffer || !defaultDailyTemplate || !dailyDoc) return null;

  return (
    <InlineCallout
      className="shrink-0"
      actions={
        <>
          <Button
            disabled={applyTemplateMutation.isPending}
            onClick={() => applyTemplateMutation.mutate(defaultDailyTemplate.id)}
            size="xs"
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

export function DailyQuietTriageStrip({
  state,
}: {
  readonly state: DailyWorkspaceState;
}): React.ReactElement | null {
  const {
    t,
    navigation,
    pendingApprovalBindings,
    unreadAgentDocsCount,
    allConflicts,
    failedBindingsCount,
  } = state;

  if (pendingApprovalBindings.length === 0 && failedBindingsCount === 0 && allConflicts.length === 0) {
    return null;
  }

  return (
    <div
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-muted/50 px-3 py-2 text-xs text-muted-foreground"
      data-testid="daily-quiet-triage-strip"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-foreground/60" />
        {pendingApprovalBindings.length > 0 && (
          <span className="font-medium text-foreground tabular-nums">
            {t("daily.quietTriageApprovals", {
              count: pendingApprovalBindings.length,
            })}
          </span>
        )}
        {unreadAgentDocsCount > 0 && (
          <span className="tabular-nums">
            {t("daily.quietTriageReviews", { count: unreadAgentDocsCount })}
          </span>
        )}
        {allConflicts.length > 0 && (
          <span className="tabular-nums">
            {t("daily.quietTriageConflicts", { count: allConflicts.length })}
          </span>
        )}
        {failedBindingsCount > 0 && (
          <span className="tabular-nums">
            {t("daily.quietTriageFailed", { count: failedBindingsCount })}
          </span>
        )}
      </div>
      <button
        className="inline-flex cursor-pointer items-center gap-1 font-medium text-foreground transition-colors hover:text-primary"
        onClick={() => navigation.openInbox?.()}
        type="button"
      >
        <span>{t("daily.quietTriageGoInbox")}</span>
        <ArrowRightIcon className="size-3" />
      </button>
    </div>
  );
}
