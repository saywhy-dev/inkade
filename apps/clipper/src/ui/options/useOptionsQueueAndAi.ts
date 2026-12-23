import { zodResolver } from "@hookform/resolvers/zod";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { createClipperSdkClient } from "../../core/connection.ts";
import { testAiProviderConnection } from "../../core/interpreter.ts";
import {
  formatClipperQueueItemAsMarkdown,
  type OutboundConfirmationMeta,
} from "../../core/offline-action-registry.ts";
import {
  clearOfflineQueueViaBackground,
  flushOfflineQueueViaBackground,
  removeOfflineQueueItemViaBackground,
  retryOfflineQueueItemViaBackground,
} from "../../core/offline-queue.ts";
import {
  AI_PROVIDER_REGISTRY,
  isLocalOpenAiCompatibleEndpoint,
} from "../../shared/clipper-catalog.ts";
import { loadOfflineQueueItems } from "../../shared/storage/offline-queue.ts";
import {
  DEFAULT_AI_PROVIDER,
  loadClipperSettings,
  normalizeServerUrl,
} from "../../shared/storage/settings.ts";
import type { ClipperAiProviderKind, ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import { useTransientFlag } from "../../shared/useTransientFlag.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { statusError, statusSuccess, type ClipperUiStatus } from "../shared/clipper-ui-helpers.ts";

export interface AiFormValues {
  aiEnabled: boolean;
  aiKind: ClipperAiProviderKind;
  aiBaseUrl: string;
  aiModel: string;
  aiApiKey: string;
}

export function useOptionsQueueAndAi(options: {
  readonly getCredentials: () => { readonly serverUrl: string; readonly token: string };
  readonly onStatus: (status: ClipperUiStatus | null) => void;
}) {
  const { getCredentials, onStatus } = options;
  const { t } = useInkadeTranslation();

  const aiSchema = useMemo(
    () =>
      z
        .object({
          aiEnabled: z.boolean(),
          aiKind: z.enum(["openai-compatible", "anthropic", "gemini"]),
          aiBaseUrl: z
            .string()
            .refine(
              (val) => !val.trim() || z.url().safeParse(normalizeServerUrl(val)).success,
              { message: t("validation.urlInvalid") },
            ),
          aiModel: z.string(),
          aiApiKey: z.string(),
        })
        .superRefine((values, ctx) => {
          if (!values.aiEnabled) return;
          if (!values.aiModel.trim()) {
            ctx.addIssue({
              code: "custom",
              path: ["aiModel"],
              message: t("clipper.optionsAiModelRequiredError"),
            });
          }
          if (!values.aiApiKey.trim() && !isLocalOpenAiCompatibleEndpoint(values.aiKind, values.aiBaseUrl)) {
            ctx.addIssue({
              code: "custom",
              path: ["aiApiKey"],
              message: t("clipper.optionsAiKeyRequiredError"),
            });
          }
        }),
    [t],
  );

  const aiForm = useForm<AiFormValues>({
    resolver: zodResolver(aiSchema),
    defaultValues: {
      aiEnabled: false,
      aiKind: DEFAULT_AI_PROVIDER.kind,
      aiBaseUrl: DEFAULT_AI_PROVIDER.baseUrl,
      aiModel: DEFAULT_AI_PROVIDER.model,
      aiApiKey: "",
    },
  });
  const { getValues: getAiValues, setValue: setAiValue } = aiForm;

  const [testingAi, setTestingAi] = useState(false);
  const [offlineQueue, setOfflineQueue] = useState<readonly ClipperOfflineQueueItem[]>([]);
  const [flushingQueue, setFlushingQueue] = useState(false);
  const [busyQueueId, setBusyQueueId] = useState<string | null>(null);
  const copiedQueueFlag = useTransientFlag<string>(1600);

  const refreshQueueItems = useCallback(async () => {
    try {
      setOfflineQueue(await loadOfflineQueueItems());
    } catch (err) {
      console.warn("[Inkade Clipper] Failed to load offline queue items:", err);
      onStatus(
        statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })),
      );
    }
  }, [onStatus, t]);

  useEffect(() => {
    void loadOfflineQueueItems()
      .then(setOfflineQueue)
      .catch((err) => {
        console.warn("[Inkade Clipper] Failed to load offline queue items:", err);
        onStatus(
          statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })),
        );
      });
  }, [onStatus, t]);

  const buildClient = useCallback(() => {
    const { serverUrl, token } = getCredentials();
    return createClipperSdkClient({
      serverUrl: normalizeServerUrl(serverUrl),
      token: token.trim(),
    });
  }, [getCredentials]);

  const buildSavedClient = useCallback(async () => {
    const saved = await loadClipperSettings();
    const serverUrl = normalizeServerUrl(saved.serverUrl);
    const token = saved.token.trim();
    if (!serverUrl || !token) {
      throw new Error("Clipper connection is not configured");
    }
    return createClipperSdkClient({ serverUrl, token });
  }, []);

  const handleAiProviderChange = useCallback(
    (nextKind: ClipperAiProviderKind) => {
      const { aiKind, aiBaseUrl, aiModel } = getAiValues();
      const prevPreset = AI_PROVIDER_REGISTRY[aiKind];
      const nextPreset = AI_PROVIDER_REGISTRY[nextKind];
      setAiValue("aiKind", nextKind, { shouldDirty: true });
      if (!aiBaseUrl.trim() || normalizeServerUrl(aiBaseUrl) === prevPreset.defaultBaseUrl) {
        setAiValue("aiBaseUrl", nextPreset.defaultBaseUrl, { shouldDirty: true, shouldValidate: true });
      }
      if (!aiModel.trim() || aiModel.trim() === prevPreset.defaultModel) {
        setAiValue("aiModel", nextPreset.defaultModel, { shouldDirty: true });
      }
    },
    [getAiValues, setAiValue],
  );

  const handleTestAi = useCallback(async () => {
    setTestingAi(true);
    onStatus(null);
    try {
      const { aiKind, aiBaseUrl, aiModel, aiApiKey } = getAiValues();
      await testAiProviderConnection({
        enabled: true,
        kind: aiKind,
        baseUrl: normalizeServerUrl(aiBaseUrl),
        model: aiModel.trim(),
        apiKey: aiApiKey.trim(),
      });
      onStatus(statusSuccess(t("clipper.aiTestSuccess")));
    } catch (error) {
      onStatus(
        statusError(
          t("clipper.aiEnrichFailed", {
            error: formatLocalizedClipperError(error, { fallback: t("common.unknownError"), t }),
          }),
        ),
      );
    } finally {
      setTestingAi(false);
    }
  }, [getAiValues, onStatus, t]);

  const handleFlushQueue = useCallback(async () => {
    setFlushingQueue(true);
    try {
      const res = await flushOfflineQueueViaBackground(await buildSavedClient());
      await refreshQueueItems();
      const baseText = t("clipper.offlineQueueFlushed", {
        synced: res.synced,
        remaining: res.remaining,
      });
      const skipped = res.skippedUnconfirmedCount ?? 0;
      const text =
        skipped > 0
          ? `${baseText} · ${t("clipper.offlineQueueSkippedConfirmHint", { count: skipped })}`
          : baseText;
      onStatus(res.remaining > 0 && res.lastError ? statusError(text) : statusSuccess(text));
    } catch (err) {
      onStatus(
        statusError(
          formatLocalizedClipperError(err, {
            fallback: t("common.unknownError"),
            isWriteOperation: true,
            t,
          }),
        ),
      );
    } finally {
      setFlushingQueue(false);
    }
  }, [buildSavedClient, onStatus, refreshQueueItems, t]);

  const handleRetryQueueItem = useCallback(
    async (id: string, confirmOutbound?: OutboundConfirmationMeta) => {
      setBusyQueueId(id);
      try {
        const res = await retryOfflineQueueItemViaBackground(
          await buildSavedClient(),
          id,
          confirmOutbound ? { confirmOutbound } : undefined,
        );
        await refreshQueueItems();
        const text = res.synced
          ? t("clipper.offlineQueueFlushed", { synced: 1, remaining: res.remaining })
          : formatLocalizedClipperError(res.error, {
              fallback: t("common.unknownError"),
              isWriteOperation: true,
              t,
            });
        onStatus(res.synced ? statusSuccess(text) : statusError(text));
      } catch (err) {
        onStatus(
          statusError(
            formatLocalizedClipperError(err, {
              fallback: t("common.unknownError"),
              isWriteOperation: true,
              t,
            }),
          ),
        );
      } finally {
        setBusyQueueId(null);
      }
    },
    [buildSavedClient, onStatus, refreshQueueItems, t],
  );

  const handleCopyQueueMarkdown = useCallback(
    async (item: ClipperOfflineQueueItem) => {
      try {
        await navigator.clipboard.writeText(formatClipperQueueItemAsMarkdown(item));
        copiedQueueFlag.trigger(item.id);
      } catch (err) {
        onStatus(
          statusError(
            formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t }),
          ),
        );
      }
    },
    [copiedQueueFlag, onStatus, t],
  );

  const handleClearQueue = useCallback(async () => {
    try {
      const snapshot = await clearOfflineQueueViaBackground();
      if (snapshot) {
        setOfflineQueue([...snapshot.items]);
      } else {
        await refreshQueueItems();
      }
    } catch (err) {
      onStatus(
        statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })),
      );
    }
  }, [onStatus, refreshQueueItems, t]);

  const handleRemoveQueueItem = useCallback(
    async (id: string) => {
      try {
        const snapshot = await removeOfflineQueueItemViaBackground(id);
        if (snapshot) {
          setOfflineQueue([...snapshot.items]);
        } else {
          await refreshQueueItems();
        }
      } catch (err) {
        onStatus(
          statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })),
        );
      }
    },
    [onStatus, refreshQueueItems, t],
  );

  // Stable identity: `useOptionsController` spreads this into a `useEffect` dep list, so a fresh
  // object per render re-ran the queue bootstrap effect and replayed the whole options load.
  return useMemo(
    () => ({
      aiForm,
      testingAi,
      offlineQueue,
      setOfflineQueue,
      refreshQueueItems,
      flushingQueue,
      busyQueueId,
      copiedQueueId: copiedQueueFlag.value,
      buildClient,
      handleAiProviderChange,
      handleTestAi,
      handleFlushQueue,
      handleRetryQueueItem,
      handleCopyQueueMarkdown,
      handleClearQueue,
      handleRemoveQueueItem,
    }),
    [
      aiForm,
      testingAi,
      offlineQueue,
      setOfflineQueue,
      refreshQueueItems,
      flushingQueue,
      busyQueueId,
      copiedQueueFlag.value,
      buildClient,
      handleAiProviderChange,
      handleTestAi,
      handleFlushQueue,
      handleRetryQueueItem,
      handleCopyQueueMarkdown,
      handleClearQueue,
      handleRemoveQueueItem,
    ],
  );
}
