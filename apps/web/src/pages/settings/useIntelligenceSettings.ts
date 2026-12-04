import {
  AI_PROVIDER_DEFAULTS,
  EMBEDDING_PROVIDER_DEFAULTS,
  type AiProviderPreset,
  type EmbeddingProviderPreset,
  type ReindexSearchResult,
  type TestEmbeddingResult,
  type TokenPermission,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  inkadeQueries,
  useInkadeAiSettings,
  useInkadeClient,
  useInkadeSearchIndexStatus,
  useInkadeWhoami,
  useInkadeWorkspaceSummary,
  useReindexSearchMutation,
  useTestEmbeddingMutation,
  useUpdateAiSettingsMutation,
} from "@inkade/sdk/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { showErrorToast, showSuccessToast } from "../../lib/undo.ts";
import {
  AI_FORM_DEFAULTS,
  buildUpdateAiPayload,
  createIntelligenceFormSchema,
  toAiFormValues,
  type AiFormValues,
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

  const updateAiMutation = useUpdateAiSettingsMutation({
    onSuccess: (saved) => {
      aiForm.reset(toAiFormValues(saved));
      showSuccessToast(t("settings.aiSaveSuccessToast"));
    },
    onError: (err) => showErrorToast(t("settings.aiSaveFailedToast"), err),
  });

  const testEmbMutation = useTestEmbeddingMutation({
    onSuccess: (res) => {
      setLastEmbTest(res);
      showSuccessToast(
        t("settings.embTestSuccess", { dimensions: res.dimensions, latencyMs: res.latencyMs, model: res.model }),
      );
    },
    onError: (err) => showErrorToast(t("settings.embTestFailedToast"), err),
  });

  const reindexMutation = useReindexSearchMutation({
    onMutate: () => setPollIndexActive(true),
    onSuccess: (result) => {
      setLastResult(result);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.searchIndexStatus() }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.storageBuckets() }),
      ]);
      showSuccessToast(
        t("settings.ragReindexSuccessToast"),
        t("settings.ragReindexResultBanner", { indexed: result.indexedCount, skipped: result.skippedCount, provider: result.provider, model: result.model }),
      );
    },
    onError: (err) => showErrorToast(t("settings.ragReindexFailedToast"), err),
    onSettled: () => setPollIndexActive(false),
  });

  return { updateAiMutation, testEmbMutation, reindexMutation };
}

export function useIntelligenceSettings() {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const [lastResult, setLastResult] = useState<ReindexSearchResult | null>(null);
  const [lastEmbTest, setLastEmbTest] = useState<TestEmbeddingResult | null>(null);
  const [pollIndexActive, setPollIndexActive] = useState(false);

  const aiSchema = useMemo(() => createIntelligenceFormSchema(t), [t]);
  const aiForm = useForm<AiFormValues>({ resolver: zodResolver(aiSchema), defaultValues: AI_FORM_DEFAULTS });

  const aiProvider = useWatch({ control: aiForm.control, name: "provider" });
  const aiClearKey = useWatch({ control: aiForm.control, name: "clearApiKey" });
  const embProvider = useWatch({ control: aiForm.control, name: "embeddingProvider" });
  const embClearKey = useWatch({ control: aiForm.control, name: "clearEmbeddingApiKey" });
  const embBaseUrlVal = useWatch({ control: aiForm.control, name: "embeddingBaseUrl" });
  const embModelVal = useWatch({ control: aiForm.control, name: "embeddingModel" });
  const embKeyDraftVal = useWatch({ control: aiForm.control, name: "embeddingApiKeyDraft" });

  const summaryQuery = useInkadeWorkspaceSummary();
  const whoamiQuery = useInkadeWhoami();
  const bucketsQuery = useQuery({ ...inkadeQueries.storageBuckets(client), retry: false });
  const aiSettingsQuery = useInkadeAiSettings();
  const indexStatusQuery = useInkadeSearchIndexStatus({ refetchInterval: pollIndexActive ? 800 : false });

  useEffect(() => {
    setPollIndexActive(Boolean(indexStatusQuery.data?.reindexing.active));
  }, [indexStatusQuery.data?.reindexing.active]);

  useEffect(() => {
    if (!aiSettingsQuery.data || aiForm.formState.isDirty) return;
    aiForm.reset(toAiFormValues(aiSettingsQuery.data));
  }, [aiForm, aiSettingsQuery.data]);

  const { updateAiMutation, testEmbMutation, reindexMutation } = useIntelligenceMutations(
    aiForm,
    setLastResult,
    setLastEmbTest,
    setPollIndexActive,
  );

  const totalDocs = (summaryQuery.data?.spaces ?? []).reduce((sum, entry) => sum + entry.activeCount, 0);
  const spaceCount = summaryQuery.data?.spaces.length ?? 0;
  const tagCount = summaryQuery.data?.tags.length ?? 0;
  const permission = whoamiQuery.data?.scope.permission ?? "admin";
  const permissionLabels: Readonly<Record<TokenPermission, string>> = {
    read: t("common.permissionRead"),
    append: t("common.permissionAppend"),
    write: t("common.permissionWrite"),
    admin: t("common.permissionAdmin"),
  };

  const indexStatus = indexStatusQuery.data;
  const providerName = lastResult?.provider ?? indexStatus?.provider ?? aiSettingsQuery.data?.embeddingProvider ?? "local";
  const modelName = lastResult?.model ?? indexStatus?.model ?? aiSettingsQuery.data?.embeddingModel ?? EMBEDDING_PROVIDER_DEFAULTS.local.model;
  const indexedDocs = indexStatus?.indexedDocuments ?? bucketsQuery.data?.indexedCount ?? totalDocs;
  const bucketTotalDocs = indexStatus?.totalDocuments ?? bucketsQuery.data?.totalDocumentCount ?? totalDocs;
  const indexedChunks = indexStatus?.indexedChunks ?? 0;
  const indexedDimensions = indexStatus?.dimensions ?? EMBEDDING_PROVIDER_DEFAULTS.local.dimensions;
  const reindexProgress = indexStatus?.reindexing;
  const progressPct = reindexProgress && reindexProgress.totalDocs > 0 ? Math.min(100, Math.round((reindexProgress.processedDocs / reindexProgress.totalDocs) * 100)) : 0;

  const bucketSegments = useStorageBucketSegments(bucketsQuery.data);
  const ragDiagnostics = useMemo(
    () =>
      JSON.stringify(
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
          usedBytes: bucketsQuery.data?.totalUsedBytes ?? 0,
          quotaBytes: bucketsQuery.data?.quotaLimitBytes ?? 0,
        },
        null,
        2,
      ),
    [bucketTotalDocs, bucketsQuery.data?.quotaLimitBytes, bucketsQuery.data?.totalUsedBytes, indexStatus?.lastIndexedAt, indexStatus?.pendingJobs, indexedChunks, indexedDimensions, indexedDocs, modelName, providerName, spaceCount, tagCount],
  );

  return {
    aiForm,
    aiSettings: aiSettingsQuery.data,
    aiProvider,
    aiClearKey,
    embProvider,
    embClearKey,
    bucketsData: bucketsQuery.data,
    bucketSegments,
    summaryPending: summaryQuery.isPending,
    totalDocs,
    spaceCount,
    tagCount,
    permissionLabel: permissionLabels[permission],
    canReindex: permission === "admin",
    providerName,
    modelName,
    indexedDocs,
    bucketTotalDocs,
    indexedChunks,
    indexedDimensions,
    lastIndexedAt: indexStatus?.lastIndexedAt ?? null,
    reindexProgress,
    progressPct,
    lastResult,
    lastEmbTest,
    ragDiagnostics,
    isLlmConfigured: Boolean(aiSettingsQuery.data?.enabled) && (aiSettingsQuery.data?.provider === "ollama" || Boolean(aiSettingsQuery.data?.hasApiKey)),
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
    onAiSubmit: aiForm.handleSubmit((values) => updateAiMutation.mutate(buildUpdateAiPayload(values))),
  };
}
