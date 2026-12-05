import {
  BRIEFING_PRESET_TEMPLATES,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type AuditBatchId,
  type BatchRollbackResult,
  type BriefingJobId,
  type BriefingPresetId,
  type DocumentId,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { toastManager } from "@inkade/ui";
import {
  useCreateBriefingJobMutation,
  useDeleteBriefingJobMutation,
  useInkadeBriefingJobs,
  useInkadeBriefingRuns,
  useInkadeContextPacks,
  useInkadeSpaces,
  useInkadeThreadBindings,
  useInkadeTokens,
  useInkadeWhoami,
  useRollbackAuditBatchMutation,
  useRunBriefingJobNowMutation,
  useUpdateBriefingJobMutation,
} from "@inkade/sdk/react";
import { useMemo, useState } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  buildBriefingJobPayload,
  createEmptyBriefingDraft,
  draftFromBriefingJob,
  draftFromBriefingPreset,
  getDefaultTimezone,
  type BriefingDraftState,
} from "./briefing-draft.ts";

export type { BriefingDraftState };

/** Displays an honest toast matching the actual batch rollback outcome instead of unconditionally showing success. */
export function notifyBatchRollbackOutcome(
  result: BatchRollbackResult,
  t: ReturnType<typeof useInkadeTranslation>["t"],
  successKey: "briefings.undoSuccessToast" | "inbox.undoBatchSuccess",
): void {
  if (result.conflicts.length > 0 && result.rolledBackCount === 0) {
    inkadeNotifier.error(
      t("briefings.undoBlockedByConflictsToast", { conflicts: result.conflicts.length }),
    );
    return;
  }
  if (result.conflicts.length > 0 && result.rolledBackCount > 0) {
    toastManager.add({
      title: t("briefings.undoPartialWithConflictsToast", {
        rolledBack: result.rolledBackCount,
        conflicts: result.conflicts.length,
      }),
      type: "warning",
      timeout: 5000,
    });
    return;
  }
  if (result.rolledBackCount === 0) {
    toastManager.add({
      title:
        result.skippedAlreadyReversedCount > 0
          ? t("briefings.undoAlreadyReversedToast", {
              skipped: result.skippedAlreadyReversedCount,
            })
          : t("briefings.undoNoChangesToast"),
      type: "info",
      timeout: 4000,
    });
    return;
  }
  inkadeNotifier.success(t(successKey, { count: result.rolledBackCount }));
}

function useBriefingJobActions(params: {
  readonly defaultArticleSpaceId: SpaceId | null;
  readonly presets: readonly (typeof BRIEFING_PRESET_TEMPLATES)[number][];
  readonly getPresetLabel: (id: BriefingPresetId) => { readonly name: string; readonly desc: string };
  readonly editingJobId: BriefingJobId | null;
  readonly draft: BriefingDraftState;
  readonly setDialogOpen: (open: boolean) => void;
}) {
  const { t } = useInkadeTranslation();
  const createJobMutation = useCreateBriefingJobMutation();
  const updateJobMutation = useUpdateBriefingJobMutation();
  const deleteJobMutation = useDeleteBriefingJobMutation();
  const runJobNowMutation = useRunBriefingJobNowMutation();
  const rollbackBatchMutation = useRollbackAuditBatchMutation();
  const [runningJobId, setRunningJobId] = useState<BriefingJobId | null>(null);
  const [undoingBatchId, setUndoingBatchId] = useState<AuditBatchId | null>(null);

  const handleQuickCreatePreset = async (presetId: BriefingPresetId) => {
    const template = params.presets.find((p) => p.id === presetId);
    if (!template) return;
    const labels = params.getPresetLabel(presetId);
    try {
      await createJobMutation.mutateAsync({
        name: labels.name,
        description: labels.desc,
        cronExpr: template.cronExpr,
        timezone: getDefaultTimezone(),
        executionPath: template.executionPath,
        promptTemplate: template.promptTemplate,
        sources: { ...template.sources },
        target: {
          ...template.target,
          targetSpaceId: template.target.mode === "space_article" ? (template.target.targetSpaceId ?? params.defaultArticleSpaceId) : null,
        },
        enabled: true,
      });
      inkadeNotifier.success(t("briefings.presetCreatedToast"), labels.name);
    } catch (err) {
      inkadeNotifier.error(t("briefings.saveFailedToast"), err);
    }
  };

  const handleSaveJob = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = buildBriefingJobPayload(params.draft, params.defaultArticleSpaceId);
    try {
      if (params.editingJobId) {
        await updateJobMutation.mutateAsync({ jobId: params.editingJobId, input: payload });
        inkadeNotifier.success(t("briefings.updatedToast"), payload.name);
      } else {
        await createJobMutation.mutateAsync(payload);
        inkadeNotifier.success(t("briefings.createdToast"), payload.name);
      }
      params.setDialogOpen(false);
    } catch (err) {
      inkadeNotifier.error(t("briefings.saveFailedToast"), err);
    }
  };

  const handleToggleEnabled = async (job: AgentBriefingJobRecord, enabled: boolean) => {
    try {
      await updateJobMutation.mutateAsync({ jobId: job.id, input: { enabled } });
      inkadeNotifier.success(t("briefings.updatedToast"), job.name);
    } catch (err) {
      inkadeNotifier.error(t("briefings.saveFailedToast"), err);
    }
  };

  const handleRunNow = async (job: AgentBriefingJobRecord) => {
    setRunningJobId(job.id);
    try {
      const run = await runJobNowMutation.mutateAsync({ jobId: job.id });
      if (run.status === "failed") inkadeNotifier.error(t("briefings.runFailedToast"), run.errorMessage ?? t("inbox.failedSummaryEmpty"));
      else if (run.status === "dispatched") inkadeNotifier.success(t("briefings.runDispatchedToast"), job.name);
      else inkadeNotifier.success(t("briefings.runSucceededToast"), job.name);
    } catch (err) {
      inkadeNotifier.error(t("briefings.runFailedToast"), err);
    } finally {
      setRunningJobId(null);
    }
  };

  const handleDeleteJob = async (job: AgentBriefingJobRecord) => {
    try {
      await deleteJobMutation.mutateAsync(job.id);
      inkadeNotifier.success(t("briefings.deletedToast"), job.name);
    } catch (err) {
      inkadeNotifier.error(t("briefings.deleteFailedToast"), err);
    }
  };

  const handleUndoBatch = async (batchId: AuditBatchId) => {
    setUndoingBatchId(batchId);
    try {
      const result = await rollbackBatchMutation.mutateAsync({ batchId });
      notifyBatchRollbackOutcome(result, t, "briefings.undoSuccessToast");
    } catch (err) {
      inkadeNotifier.error(t("briefings.undoFailedToast"), err);
    } finally {
      setUndoingBatchId(null);
    }
  };

  return {
    runningJobId,
    undoingBatchId,
    creatingPresetPending: createJobMutation.isPending,
    deletingJobPending: deleteJobMutation.isPending,
    savingPending: createJobMutation.isPending || updateJobMutation.isPending,
    handleQuickCreatePreset,
    handleSaveJob,
    handleToggleEnabled,
    handleRunNow,
    handleDeleteJob,
    handleUndoBatch,
  };
}

export function useBriefingJobs() {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const whoamiQuery = useInkadeWhoami();
  const isAdmin = whoamiQuery.data?.scope.permission === "admin";
  const isReadOnly = whoamiQuery.data?.scope.permission === "read";

  const jobsQuery = useInkadeBriefingJobs();
  const runsQuery = useInkadeBriefingRuns({ limit: 50 });
  const spacesQuery = useInkadeSpaces();
  const packsQuery = useInkadeContextPacks();
  const bindingsQuery = useInkadeThreadBindings({});
  const tokensQuery = useInkadeTokens({ enabled: isAdmin });

  const activeSpaces = useMemo(() => (spacesQuery.data ?? []).filter((s) => s.archivedAt === null), [spacesQuery.data]);
  const defaultArticleSpaceId = useMemo(
    () => activeSpaces.find((s) => s.slug === "research")?.id ?? activeSpaces.find((s) => s.slug !== "daily")?.id ?? activeSpaces[0]?.id ?? null,
    [activeSpaces],
  );
  const activeTokens = useMemo(() => (tokensQuery.data ?? []).filter((tk) => tk.revokedAt === null), [tokensQuery.data]);
  const activeBindings = useMemo(() => (bindingsQuery.data ?? []).filter((b) => b.status !== "archived"), [bindingsQuery.data]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingJobId, setEditingJobId] = useState<BriefingJobId | null>(null);
  const [draft, setDraft] = useState<BriefingDraftState>(() => createEmptyBriefingDraft(defaultArticleSpaceId));

  const jobs = jobsQuery.data?.jobs ?? [];
  const presets = jobsQuery.data?.presets ?? BRIEFING_PRESET_TEMPLATES;
  const runsByJobId = useMemo(() => {
    const grouped = new Map<BriefingJobId, AgentBriefingRunRecord[]>();
    for (const run of runsQuery.data ?? []) {
      const list = grouped.get(run.jobId) ?? [];
      if (list.length < 5) list.push(run);
      grouped.set(run.jobId, list);
    }
    return grouped;
  }, [runsQuery.data]);

  const getPresetLabel = (presetId: BriefingPresetId) =>
    presetId === "morning_clips_rss"
      ? { name: t("briefings.presetMorningName"), desc: t("briefings.presetMorningDesc") }
      : { name: t("briefings.presetWeeklyName"), desc: t("briefings.presetWeeklyDesc") };

  const actions = useBriefingJobActions({
    defaultArticleSpaceId,
    presets,
    getPresetLabel,
    editingJobId,
    draft,
    setDialogOpen,
  });

  return {
    isAdmin,
    isReadOnly,
    jobs,
    jobsPending: jobsQuery.isPending,
    presets,
    runsByJobId,
    activeSpaces,
    defaultArticleSpaceId,
    activeTokens,
    activeBindings,
    contextPacks: packsQuery.data ?? [],
    dialogOpen,
    setDialogOpen,
    editingJobId,
    draft,
    setDraft,
    getPresetLabel,
    openCreateDialog: (presetId?: BriefingPresetId) => {
      setEditingJobId(null);
      const template = presetId ? presets.find((p) => p.id === presetId) : undefined;
      setDraft(presetId && template ? draftFromBriefingPreset(template, getPresetLabel(presetId), defaultArticleSpaceId) : createEmptyBriefingDraft(defaultArticleSpaceId));
      setDialogOpen(true);
    },
    openEditDialog: (job: AgentBriefingJobRecord) => {
      setEditingJobId(job.id);
      setDraft(draftFromBriefingJob(job));
      setDialogOpen(true);
    },
    handleOpenDoc: (docId: DocumentId) => navigation.openDocument(docId),
    ...actions,
  };
}
