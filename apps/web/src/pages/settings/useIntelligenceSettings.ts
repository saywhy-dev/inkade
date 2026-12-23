import { zodResolver } from "@hookform/resolvers/zod";
import {
  AI_PROVIDER_DEFAULTS,
  AI_PROVIDER_PRESETS,
  EMBEDDING_PROVIDER_DEFAULTS,
  TOKEN_PERMISSIONS,
  type AiProviderPreset,
  type AiSettingsRecord,
  type EmbeddingProviderPreset,
  type ReindexSearchResult,
  type SearchIndexStatus,
  type TestEmbeddingResult,
  type WorkspaceSummary,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  inkadeQueries,
  useInkadeAiSettings,
  useInkadeClient,
  useInkadeStorageBuckets,
  useInkadeWhoami,
  useInkadeWorkspaceSummary,
  useReindexSearchMutation,
  useTestEmbeddingMutation,
  useUpdateAiSettingsMutation,
} from "@inkade/sdk/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { getPermissionLabel } from "../../features/shell/document-kind-ui-registry.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import {
  AI_FORM_DEFAULTS,
  type AiFormValues,
  buildUpdateAiPayload,
  createIntelligenceFormSchema,
  toAiFormValues,
} from "./intelligence-form.ts";
import { useStorageBucketSegments } from "./use-storage-bucket-segments.ts";

function useIntelligenceMutations(
  aiForm: ReturnType<typeof useForm<AiFormValues>>,
  setLastResult: (r: ReindexSearchResult | null) => void,
  setLastEmbTest: (r: TestEmbeddingResult | null) => void,
  setPollIndexActive: (active: boolean) => void,
) {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();

  // No hook-level success/error callback: an explicit save may reset the form, an instant toggle
  // must never reset it (it would wipe unsaved Base URL / model / API key drafts).
  const updateAiMutation = useUpdateAiSettingsMutation();

  const testEmbMutation = useTestEmbeddingMutation({
    onMutate: () => setLastEmbTest(null),
    onSuccess: (res) => {
      setLastEmbTest(res);
      if (!res.ok) {
        inkadeNotifier.error(
          t("settings.embTestFailedToast"),
          res.message?.trim() || undefined,
        );
        return;
      }
      inkadeNotifier.success(
        t("settings.embTestSuccess", { dimensions: res.dimensions, latencyMs: res.latencyMs, model: res.model }),
      );
    },
    onError: (err) => {
      setLastEmbTest(null);
      inkadeNotifier.error(t("settings.embTestFailedToast"), err);
    },
  });

  const reindexMutation = useReindexSearchMutation({
    onMutate: () => setPollIndexActive(true),
    onSuccess: (result) => {
      setLastResult(result);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.searchIndexStatus() }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.storageBuckets() }),
      ]);
      inkadeNotifier.success(
        t("settings.ragReindexSuccessToast"),
        t("settings.ragReindexResultBanner", {
          indexed: result.indexedCount,
          skipped: result.skippedCount,
          provider: result.provider,
          model: result.model,
        }),
      );
    },
    onError: (err) => inkadeNotifier.error(t("settings.ragReindexFailedToast"), err),
    onSettled: () => setPollIndexActive(false),
  });

  return { updateAiMutation, testEmbMutation, reindexMutation };
}

function deriveIntelligenceMetrics(params: {
  readonly summary: WorkspaceSummary | undefined;
  readonly buckets: ReturnType<typeof useInkadeStorageBuckets>["data"];
  readonly aiSettings: AiSettingsRecord | undefined;
  readonly indexStatus: SearchIndexStatus | undefined;
  readonly lastResult: ReindexSearchResult | null;
}) {
  const { summary, buckets, aiSettings, indexStatus, lastResult } = params;
  const totalDocs = (summary?.spaces ?? []).reduce((sum, entry) => sum + entry.activeCount, 0);
  const spaceCount = summary?.spaces.length ?? 0;
  const tagCount = summary?.tags.length ?? 0;
  const providerName = lastResult?.provider ?? indexStatus?.provider ?? aiSettings?.embeddingProvider ?? "local";
  const modelName =
    lastResult?.model ?? indexStatus?.model ?? aiSettings?.embeddingModel ?? EMBEDDING_PROVIDER_DEFAULTS.local.model;
  const indexedDocs = indexStatus?.indexedEntities ?? buckets?.indexedCount ?? totalDocs;
  const bucketTotalDocs = indexStatus?.totalEntities ?? buckets?.totalDocumentCount ?? totalDocs;
  const indexedChunks = indexStatus?.indexedChunks ?? 0;
  const indexedDimensions = indexStatus?.dimensions ?? EMBEDDING_PROVIDER_DEFAULTS.local.dimensions;
  const rawReindexing = indexStatus?.reindexing;
  const reindexProgress = rawReindexing
    ? {
        active: rawReindexing.active,
        processedDocs: rawReindexing.processedEntities,
        totalDocs: rawReindexing.totalEntities,
        processedChunks: rawReindexing.processedChunks,
      }
    : undefined;
  const progressPct =
    reindexProgress && reindexProgress.totalDocs > 0
      ? Math.min(100, Math.round((reindexProgress.processedDocs / reindexProgress.totalDocs) * 100))
      : 0;
  const ragDiagnostics = JSON.stringify(
    {
      engine: "orama-hybrid",
      provider: providerName,
      model: modelName,
      dimensions: indexedDimensions,
      indexedDocs,
      indexedChunks,
      totalDocs: bucketTotalDocs,
      pendingJobs: indexStatus?.pendingJobs ?? 0,
      lastIndexedAt: indexStatus?.lastIndexedAt ?? null,
      spaces: spaceCount,
      tags: tagCount,
      usedBytes: buckets?.totalUsedBytes ?? 0,
      quotaBytes: buckets?.quotaLimitBytes ?? 0,
    },
    null,
    2,
  );
  return {
    totalDocs,
    spaceCount,
    tagCount,
    providerName,
    modelName,
    indexedDocs,
    bucketTotalDocs,
    indexedChunks,
    indexedDimensions,
    lastIndexedAt: indexStatus?.lastIndexedAt ?? null,
    reindexProgress,
    progressPct,
    ragDiagnostics,
    isLlmConfigured:
      Boolean(aiSettings?.enabled) && (aiSettings?.provider === AI_PROVIDER_PRESETS.byKey.Ollama || Boolean(aiSettings?.hasApiKey)),
  };
}

type AiForm = ReturnType<typeof useForm<AiFormValues>>;
type AiSaveMutation = ReturnType<typeof useUpdateAiSettingsMutation>;

/**
 * Instant AI gateway switch: optimistic paint, honest rollback on failure, and — critically —
 * never `reset(...)` the form so unsaved Base URL / model / API key drafts survive the toggle.
 */
function createInstantAiToggle(
  aiForm: AiForm,
  mutate: AiSaveMutation["mutate"],
  t: ReturnType<typeof useInkadeTranslation>["t"],
): (enabled: boolean) => void {
  return (enabled) => {
    const previousEnabled = aiForm.getValues("enabled");
    aiForm.setValue("enabled", enabled, { shouldDirty: false });
    mutate(
      { enabled },
      {
        onSuccess: (saved) => {
          aiForm.resetField("enabled", { defaultValue: saved.enabled });
          inkadeNotifier.success(t("settings.aiInstantToggleToast"));
        },
        onError: (err) => {
          aiForm.setValue("enabled", previousEnabled, { shouldDirty: false });
          inkadeNotifier.error(t("settings.aiToggleFailedToast"), err);
        },
      },
    );
  };
}

export function useIntelligenceSettings() {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const [lastResult, setLastResult] = useState<ReindexSearchResult | null>(null);
  const [lastEmbTest, setLastEmbTest] = useState<TestEmbeddingResult | null>(null);
  const [reindexRequested, setReindexRequested] = useState(false);

  const aiSchema = useMemo(() => createIntelligenceFormSchema(t), [t]);
  const aiForm = useForm<AiFormValues>({ resolver: zodResolver(aiSchema), defaultValues: AI_FORM_DEFAULTS });

  const aiEnabled = useWatch({ control: aiForm.control, name: "enabled" });
  const aiProvider = useWatch({ control: aiForm.control, name: "provider" });
  const aiClearKey = useWatch({ control: aiForm.control, name: "clearApiKey" });
  const embProvider = useWatch({ control: aiForm.control, name: "embeddingProvider" });
  const embClearKey = useWatch({ control: aiForm.control, name: "clearEmbeddingApiKey" });
  const embBaseUrlVal = useWatch({ control: aiForm.control, name: "embeddingBaseUrl" });
  const embModelVal = useWatch({ control: aiForm.control, name: "embeddingModel" });
  const embKeyDraftVal = useWatch({ control: aiForm.control, name: "embeddingApiKeyDraft" });

  const summaryQuery = useInkadeWorkspaceSummary();
  const whoamiQuery = useInkadeWhoami();
  const bucketsQuery = useInkadeStorageBuckets();
  const aiSettingsQuery = useInkadeAiSettings();
  const indexStatusQuery = useQuery({
    ...inkadeQueries.searchIndexStatus(client),
    refetchInterval: (query) =>
      reindexRequested || query.state.data?.reindexing?.active ? 800 : false,
  });

  useEffect(() => {
    if (!aiSettingsQuery.data || aiForm.formState.isDirty) return;
    aiForm.reset(toAiFormValues(aiSettingsQuery.data));
  }, [aiForm, aiSettingsQuery.data]);

  const { updateAiMutation, testEmbMutation, reindexMutation } = useIntelligenceMutations(
    aiForm,
    setLastResult,
    setLastEmbTest,
    setReindexRequested,
  );
  const saveAiDraftForLeave = useCallback(async (): Promise<boolean> => {
    if (!aiForm.formState.isDirty) return true;
    if (!(await aiForm.trigger())) return false;
    try {
      const saved = await updateAiMutation.mutateAsync(buildUpdateAiPayload(aiForm.getValues()));
      aiForm.reset(toAiFormValues(saved));
      inkadeNotifier.success(t("settings.aiSaveSuccessToast"));
      return true;
    } catch (err) {
      inkadeNotifier.error(t("settings.aiSaveFailedToast"), err);
      return false;
    }
  }, [aiForm, t, updateAiMutation]);
  // Fail-closed UI guard: never advertise admin controls while whoami is loading or failed.
  const permission = whoamiQuery.data?.scope.permission ?? TOKEN_PERMISSIONS.byKey.Read;
  const permissionLabel =
    whoamiQuery.isPending && !whoamiQuery.data
      ? t("common.loading")
      : getPermissionLabel(permission, t);
  const bucketSegments = useStorageBucketSegments(bucketsQuery.data);
  const derived = useMemo(
    () =>
      deriveIntelligenceMetrics({
        summary: summaryQuery.data,
        buckets: bucketsQuery.data,
        aiSettings: aiSettingsQuery.data,
        indexStatus: indexStatusQuery.data,
        lastResult,
      }),
    [aiSettingsQuery.data, bucketsQuery.data, indexStatusQuery.data, lastResult, summaryQuery.data],
  );

  return {
    ...derived,
    aiForm,
    aiSettings: aiSettingsQuery.data,
    aiEnabled,
    aiProvider,
    aiClearKey,
    embProvider,
    embClearKey,
    bucketsData: bucketsQuery.data,
    bucketSegments,
    summaryPending: summaryQuery.isPending,
    permissionLabel,
    canReindex: permission === TOKEN_PERMISSIONS.byKey.Admin,
    lastResult,
    lastEmbTest,
    reindexPending: reindexMutation.isPending,
    testEmbPending: testEmbMutation.isPending,
    saveAiPending: updateAiMutation.isPending,
    onReindex: () => reindexMutation.mutate(),
    onProviderChange: (next: AiProviderPreset) => {
      aiForm.setValue("provider", next, { shouldDirty: true });
      const defaults = AI_PROVIDER_DEFAULTS[next];
      if (defaults.baseUrl) aiForm.setValue("baseUrl", defaults.baseUrl, { shouldDirty: true });
      aiForm.setValue("model", defaults.model, { shouldDirty: true });
    },
    onEmbeddingProviderChange: (next: EmbeddingProviderPreset) => {
      aiForm.setValue("embeddingProvider", next, { shouldDirty: true });
      const defaults = EMBEDDING_PROVIDER_DEFAULTS[next];
      aiForm.setValue("embeddingBaseUrl", defaults.baseUrl, { shouldDirty: true });
      aiForm.setValue("embeddingModel", defaults.model, { shouldDirty: true });
      setLastEmbTest(null);
    },
    onTestEmbedding: () =>
      testEmbMutation.mutate({
        embeddingProvider: embProvider,
        ...(embBaseUrlVal.trim() ? { embeddingBaseUrl: embBaseUrlVal.trim() } : {}),
        ...(embModelVal.trim() ? { embeddingModel: embModelVal.trim() } : {}),
        ...(embKeyDraftVal.trim() ? { embeddingApiKey: embKeyDraftVal.trim() } : {}),
      }),
    onToggleAiEnabled: createInstantAiToggle(aiForm, updateAiMutation.mutate, t),
    saveAiDraftForLeave,
    onAiSubmit: aiForm.handleSubmit((values) =>
      updateAiMutation.mutate(buildUpdateAiPayload(values), {
        onSuccess: (saved) => {
          aiForm.reset(toAiFormValues(saved));
          inkadeNotifier.success(t("settings.aiSaveSuccessToast"));
        },
        onError: (err) => inkadeNotifier.error(t("settings.aiSaveFailedToast"), err),
      }),
    ),
  };
}
