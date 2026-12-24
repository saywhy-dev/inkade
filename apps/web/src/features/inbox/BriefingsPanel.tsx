import type { AgentBriefingJobRecord, BriefingPresetId, BriefingPresetTemplate } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Card, cn, EmptyState, Skeleton } from "@inkade/ui";
import { CalendarMarkIcon, PlusIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { BriefingJobCard } from "./BriefingJobCard.tsx";
import { BriefingJobDialog } from "./BriefingJobDialog.tsx";
import { formatCronHumanReadable } from "./cron-format.ts";
import { useBriefingJobs } from "./useBriefingJobs.ts";

export interface BriefingsPanelProps {
  readonly className?: string | undefined;
  readonly embedded?: boolean | undefined;
}

function isJobMatchingPreset(
  job: AgentBriefingJobRecord,
  preset: BriefingPresetTemplate,
  presetName: string,
): boolean {
  if (job.cronExpr !== preset.cronExpr) return false;
  if (
    job.target.mode === preset.target.mode &&
    job.target.sectionHeading === preset.target.sectionHeading
  ) {
    return true;
  }
  const hasDistinctPresetTag = preset.target.tags.some(
    (tag) => tag !== "briefing" && job.target.tags.includes(tag),
  );
  if (hasDistinctPresetTag) return true;
  if (job.promptTemplate.trim() === preset.promptTemplate.trim()) return true;
  return job.name.trim() === presetName.trim();
}

function BriefingPresetsBar({
  presets,
  jobs,
  creatingPending,
  getPresetLabel,
  onCustomize,
  onQuickCreate,
}: {
  readonly presets: readonly BriefingPresetTemplate[];
  readonly jobs: readonly AgentBriefingJobRecord[];
  readonly creatingPending: boolean;
  readonly getPresetLabel: (id: BriefingPresetId) => { readonly name: string; readonly desc: string };
  readonly onCustomize: (id: BriefingPresetId) => void;
  readonly onQuickCreate: (id: BriefingPresetId) => Promise<void>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
        <SparklesIcon className="size-3.5" />
        <span>{t("briefings.presetsTitle")}</span>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">{t("briefings.offlineBriefingNote")}</p>
      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
        {presets.map((preset) => {
          const labels = getPresetLabel(preset.id);
          const matchingJobsCount = jobs.filter((j) =>
            isJobMatchingPreset(j, preset, labels.name),
          ).length;
          const isConfigured = matchingJobsCount > 0;
          return (
            <div className={cn("flex flex-col justify-between gap-2.5 rounded-lg border px-3.5 py-3", isConfigured ? "border-primary/40 bg-primary/[0.04]" : "border-border/70 bg-muted/25")} key={preset.id}>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-medium text-foreground">{labels.name}</span>
                  <Badge size="sm" title={preset.cronExpr} variant="outline">
                    {formatCronHumanReadable(preset.cronExpr, t, locale)}
                  </Badge>
                  {isConfigured ? <Badge size="sm" variant="secondary">{t("briefings.presetActiveBadge")}</Badge> : null}
                </div>
                <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">{labels.desc}</p>
                {isConfigured ? (
                  <p className="mt-1 text-[11px] text-warning-text" data-testid={`briefing-duplicate-preset-${preset.id}`}>
                    {t("settings.briefingScheduleDuplicatePresetHint", { count: matchingJobsCount })}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
                <Button disabled={creatingPending} onClick={() => onCustomize(preset.id)} size="xs" variant="ghost">{t("briefings.customizePresetBtn")}</Button>
                <Button disabled={creatingPending} onClick={() => void onQuickCreate(preset.id)} size="xs" variant="outline">
                  {isConfigured ? t("briefings.usePresetAgainBtn") : t("briefings.usePresetBtn")}
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function BriefingsPanel({ className, embedded = false }: BriefingsPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const state = useBriefingJobs();

  const body = (
    <>
      {embedded && !state.isReadOnly && state.jobs.length > 0 ? (
        <div className="flex items-center justify-end gap-2">
          <Button onClick={() => state.openCreateDialog()} size="xs" variant="default">
            <PlusIcon />
            <span>{t("briefings.newJobBtn")}</span>
          </Button>
        </div>
      ) : null}
      {!embedded ? (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <CalendarMarkIcon className="size-4 text-primary" />
              <h2 className="text-base font-semibold tracking-tight text-foreground">{t("briefings.sectionTitle")}</h2>
              {state.jobs.length > 0 ? <Badge size="sm" variant="secondary">{state.jobs.length}</Badge> : null}
            </div>
            <p className="text-xs text-muted-foreground">{t("briefings.sectionDesc")}</p>
          </div>
          {!state.isReadOnly && state.jobs.length > 0 ? (
            <Button onClick={() => state.openCreateDialog()} size="sm" variant="default">
              <PlusIcon />
              <span>{t("briefings.newJobBtn")}</span>
            </Button>
          ) : null}
        </div>
      ) : null}

      {!state.isReadOnly ? (
        <BriefingPresetsBar
          creatingPending={state.creatingPresetPending}
          getPresetLabel={state.getPresetLabel}
          jobs={state.jobs}
          onCustomize={state.openCreateDialog}
          onQuickCreate={state.handleQuickCreatePreset}
          presets={state.presets}
        />
      ) : null}

      {state.jobsPending ? (
        <div aria-busy="true" className="flex flex-col gap-2">
          <Skeleton className="h-14 w-full rounded-lg" />
          <Skeleton className="h-14 w-full rounded-lg" />
        </div>
      ) : state.jobs.length === 0 ? (
        state.isReadOnly ? (
          <EmptyState
            className="items-start rounded-lg px-4 py-4 text-left [&_[data-slot=empty-header]]:items-start [&_[data-slot=empty-header]]:text-left"
            density="compact"
            description={t("briefings.emptyDesc")}
            icon={<CalendarMarkIcon />}
            surface="dashed"
            title={t("briefings.emptyTitle")}
          />
        ) : (
          <EmptyState
            actions={
              <Button onClick={() => state.openCreateDialog()} size="xs" type="button" variant="outline">
                <PlusIcon />
                <span>{t("briefings.newJobBtn")}</span>
              </Button>
            }
            className="items-start rounded-lg px-4 py-4 text-left [&_[data-slot=empty-header]]:items-start [&_[data-slot=empty-header]]:text-left"
            density="compact"
            description={t("briefings.emptyActionDesc")}
            icon={<CalendarMarkIcon />}
            surface="dashed"
            title={t("briefings.emptyTitle")}
          />
        )
      ) : (
        <div className="flex flex-col gap-3">
          {state.jobs.map((job) => (
            <BriefingJobCard
              deletingPending={state.deletingJobPending}
              isReadOnly={state.isReadOnly}
              isRunningThis={state.runningJobId === job.id}
              isTogglingThis={state.togglingJobId === job.id}
              job={job}
              key={job.id}
              onDelete={state.handleDeleteJob}
              onEdit={state.openEditDialog}
              onOpenDoc={state.handleOpenDoc}
              onRunNow={state.handleRunNow}
              onToggleEnabled={state.handleToggleEnabled}
              onUndoBatch={state.handleUndoBatch}
              runs={state.runsByJobId.get(job.id) ?? []}
              surface={embedded ? "standalone" : "embedded"}
              undoingBatchId={state.undoingBatchId}
            />
          ))}
        </div>
      )}

      <BriefingJobDialog
        activeBindings={state.activeBindings}
        activeSpaces={state.activeSpaces}
        activeTokens={state.activeTokens}
        contextPacks={state.contextPacks}
        defaultArticleSpaceId={state.defaultArticleSpaceId}
        draft={state.draft}
        editingJobId={state.editingJobId}
        isAdmin={state.isAdmin}
        onOpenChange={state.setDialogOpen}
        onSave={state.handleSaveJob}
        open={state.dialogOpen}
        savingPending={state.savingPending}
        setDraft={state.setDraft}
      />
    </>
  );

  if (embedded) {
    return (
      <div className={cn("flex flex-col gap-4", className)} data-testid="briefings-panel">
        {body}
      </div>
    );
  }

  return (
    <Card className={cn("gap-4 p-5", className)} data-testid="briefings-panel">
      {body}
    </Card>
  );
}
