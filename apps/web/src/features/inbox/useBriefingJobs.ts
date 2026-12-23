import {
  ADE_THREAD_STATUSES,
  BRIEFING_PRESET_IDS,
  BRIEFING_PRESET_TEMPLATES,
  BRIEFING_RUN_STATUSES,
  BRIEFING_TARGET_MODES,
  TOKEN_PERMISSIONS,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type AuditBatchId,
  type BriefingJobId,
  type BriefingPresetId,
  type DocumentId,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useCreateBriefingJobMutation,
  useDeleteBriefingJobMutation,
  useInkadeBriefingJobs,
  useInkadeBriefingRuns,
  useInkadeContextPacks,
  useInkadeSpaces,
  useInkadeTokens,
  useInkadeWhoami,
  useRollbackAuditBatchMutation,
  useRunBriefingJobNowMutation,
  useUpdateBriefingJobMutation,
} from "@inkade/client-runtime";
import { presentUserFacingError } from "@inkade/ui";
import { useMemo, useState } from "react";
import { useWorkspaceThreadBindings } from "../../lib/useWorkspaceThreadBindings.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier, notifyBatchRollbackOutcome } from "../shell/notifier.ts";
import { formatLocalizedBriefingError } from "./briefings-i18n.ts";
import {
  buildBriefingJobPayload,
  createEmptyBriefingDraft,
  draftFromBriefingJob,
  draftFromBriefingPreset,
  getDefaultTimezone,
  type BriefingDraftState,
} from "./briefing-draft.ts";

export type { BriefingDraftState };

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
  const [togglingJobId, setTogglingJobId] = useState<BriefingJobId | null>(null);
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
          targetSpaceId: template.target.mode === BRIEFING_TARGET_MODES.byKey.SpaceArticle ? (template.target.targetSpaceId ?? params.defaultArticleSpaceId) : null,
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
    if (!params.draft.sourceAllSpaces && params.draft.sourceSpaceIds.length === 0) {
      inkadeNotifier.error(t("briefings.sourceSpacesRequired"));
      return;
    }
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
    if (togglingJobId === job.id) return;
    setTogglingJobId(job.id);
    try {
      await updateJobMutation.mutateAsync({ jobId: job.id, input: { enabled } });
      inkadeNotifier.success(t("briefings.updatedToast"), job.name);
    } catch (err) {
      inkadeNotifier.error(t("briefings.saveFailedToast"), err);
    } finally {
      setTogglingJobId(null);
    }
  };

  const handleRunNow = async (job: AgentBriefingJobRecord) => {
    setRunningJobId(job.id);
    try {
      const run = await runJobNowMutation.mutateAsync({ jobId: job.id });
      if (run.status === BRIEFING_RUN_STATUSES.byKey.Failed) {
        presentUserFacingError(undefined, {
          notifier: inkadeNotifier,
          title: t("briefings.runFailedToast"),
          fallbackDescription: formatLocalizedBriefingError(run.errorMessage, t("inbox.failedSummaryEmpty"), t),
        });
      }
      else if (run.status === BRIEFING_RUN_STATUSES.byKey.Dispatched) inkadeNotifier.success(t("briefings.runDispatchedToast"), job.name);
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
      throw err;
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
    togglingJobId,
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
  const isAdmin = whoamiQuery.data?.scope.permission === TOKEN_PERMISSIONS.byKey.Admin;
  const isReadOnly = whoamiQuery.data?.scope.permission === TOKEN_PERMISSIONS.byKey.Read;

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingJobId, setEditingJobId] = useState<BriefingJobId | null>(null);
  const [draft, setDraft] = useState<BriefingDraftState>(() => createEmptyBriefingDraft(null));

  const jobsQuery = useInkadeBriefingJobs();
  const runsQuery = useInkadeBriefingRuns({ limit: 50 });
  const spacesQuery = useInkadeSpaces();
  const packsQuery = useInkadeContextPacks({ enabled: dialogOpen });
  const bindingsQuery = useWorkspaceThreadBindings({}, { enabled: dialogOpen });
  const tokensQuery = useInkadeTokens({ enabled: isAdmin && dialogOpen });

  const activeSpaces = useMemo(() => (spacesQuery.data ?? []).filter((s) => s.archivedAt === null), [spacesQuery.data]);
  const defaultArticleSpaceId = useMemo(
    () => activeSpaces.find((s) => s.slug === "research")?.id ?? activeSpaces.find((s) => s.slug !== "daily")?.id ?? activeSpaces[0]?.id ?? null,
    [activeSpaces],
  );
  const activeTokens = useMemo(() => (tokensQuery.data ?? []).filter((tk) => tk.revokedAt === null), [tokensQuery.data]);
  const activeBindings = useMemo(() => (bindingsQuery.data ?? []).filter((b) => b.status !== ADE_THREAD_STATUSES.byKey.Archived), [bindingsQuery.data]);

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

  const getPresetLabel = (presetId: BriefingPresetId) => {
    if (presetId === BRIEFING_PRESET_IDS.byKey.MorningClipsRss) {
      return { name: t("briefings.presetMorningName"), desc: t("briefings.presetMorningDesc") };
    }
    if (presetId === BRIEFING_PRESET_IDS.byKey.DailyTasksFocus) {
      return { name: t("briefings.presetDailyTasksName"), desc: t("briefings.presetDailyTasksDesc") };
    }
    return { name: t("briefings.presetWeeklyName"), desc: t("briefings.presetWeeklyDesc") };
  };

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
    handleOpenDoc: (docId: DocumentId) => navigation.openSidePeek(docId),
    ...actions,
  };
}
