import { zodResolver } from "@hookform/resolvers/zod";
import type { Space } from "@inkade/core";
import { setInkadeLocale, useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import type { TagSuggestionItem } from "@inkade/ui/composites";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import {
  createClipperSdkClient,
  resolveClipperConnection,
  type ClipperConnectionInfo,
} from "../../core/connection.ts";
import { probeLocalInkadeServers } from "../../core/local-probe.ts";
import { loadOfflineQueueItems } from "../../shared/storage/offline-queue.ts";
import {
  DEFAULT_CLIPPER_SETTINGS,
  loadClipperSettings,
  normalizeServerUrl,
  saveClipperSettings,
} from "../../shared/storage/settings.ts";
import { loadCachedWorkspaceTags } from "../../shared/storage/tag-cache.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import { formatErrorMessage } from "../../shared/webext.ts";
import { statusError, statusSuccess, type ClipperUiStatus } from "../shared/clipper-ui-helpers.ts";
import { useClipperThemeAndStorageSync } from "../shared/useSettingsSync.ts";
import {
  createOptionsConnectionSchema,
  INITIAL_CAPTURE_SETTINGS,
  pickOptionsCaptureSettings,
  type ConnectionFormValues,
  type OptionsCaptureSettings,
} from "./options-schemas.ts";
import { useOptionsQueueAndAi, type AiFormValues } from "./useOptionsQueueAndAi.ts";

export type { AiFormValues, ConnectionFormValues, OptionsCaptureSettings };

export function useOptionsController() {
  const { t } = useInkadeTranslation();
  const { setLocale } = useInkadeLocale();

  const connectionSchema = useMemo(() => createOptionsConnectionSchema(t), [t]);
  const connectionForm = useForm<ConnectionFormValues>({
    resolver: zodResolver(connectionSchema),
    defaultValues: {
      serverUrl: DEFAULT_CLIPPER_SETTINGS.serverUrl,
      webAppUrl: "",
      token: "",
    },
  });
  const {
    reset: resetConnectionForm,
    getValues: getConnectionValues,
    setValue: setConnectionValue,
  } = connectionForm;

  const watchedServerUrl = useWatch({ control: connectionForm.control, name: "serverUrl" });
  const watchedToken = useWatch({ control: connectionForm.control, name: "token" });

  const [capture, setCapture] = useState<OptionsCaptureSettings>(INITIAL_CAPTURE_SETTINGS);
  const [spaces, setSpaces] = useState<readonly Space[]>([]);
  const [tagSuggestions, setTagSuggestions] = useState<readonly TagSuggestionItem[]>([]);
  const [connInfo, setConnInfo] = useState<ClipperConnectionInfo | null>(null);
  const [testing, setTesting] = useState(false);
  const [probing, setProbing] = useState(false);
  const [status, setStatus] = useState<ClipperUiStatus | null>(null);

  const queueAndAi = useOptionsQueueAndAi({
    getCredentials: () => {
      const { serverUrl, token } = getConnectionValues();
      return { serverUrl, token };
    },
    onStatus: setStatus,
  });
  const { aiForm, setOfflineQueue, refreshQueueItems } = queueAndAi;
  const { reset: resetAiForm, getValues: getAiValues } = aiForm;

  const hydrateFromSettings = useCallback(
    async (loaded: ClipperSettings) => {
      resetConnectionForm({
        serverUrl: loaded.serverUrl,
        webAppUrl: loaded.webAppUrl,
        token: loaded.token,
      });
      setCapture(pickOptionsCaptureSettings(loaded));
      setLocale(loaded.locale);
      resetAiForm({
        aiEnabled: loaded.aiProvider.enabled,
        aiKind: loaded.aiProvider.kind,
        aiBaseUrl: loaded.aiProvider.baseUrl,
        aiModel: loaded.aiProvider.model,
        aiApiKey: loaded.aiProvider.apiKey,
      });

      if (loaded.serverUrl && loaded.token) {
        try {
          const client = createClipperSdkClient(loaded);
          const conn = await resolveClipperConnection(client);
          setConnInfo(conn);
          setSpaces(conn.visibleSpaces.filter((s) => s.archivedAt === null));
        } catch (err) {
          console.warn("[Inkade Clipper] Failed to refresh connection on options load:", err);
        }
      }
    },
    [resetAiForm, resetConnectionForm, setLocale],
  );

  useClipperThemeAndStorageSync({
    surfaceThemeOverride: capture.surfaceTheme,
    accentPresetOverride: capture.accentPreset,
    onSettingsExternalChange: hydrateFromSettings,
    onOfflineQueueExternalChange: refreshQueueItems,
  });

  useEffect(() => {
    void (async () => {
      const [loaded, queueItems, cachedTags] = await Promise.all([
        loadClipperSettings(),
        loadOfflineQueueItems(),
        loadCachedWorkspaceTags(),
      ]);
      setOfflineQueue(queueItems);
      if (cachedTags?.tags) setTagSuggestions(cachedTags.tags);
      await hydrateFromSettings(loaded);
    })();
  }, [hydrateFromSettings, setOfflineQueue]);

  const handleTestConnection = useCallback(async () => {
    setTesting(true);
    setStatus(null);
    try {
      const conn = await resolveClipperConnection(queueAndAi.buildClient());
      setConnInfo(conn);
      setSpaces(conn.visibleSpaces.filter((s) => s.archivedAt === null));
      if (!capture.defaultSpaceId && conn.defaultSpaceId) {
        setCapture((prev) => ({
          ...prev,
          defaultSpaceId: prev.defaultSpaceId || conn.defaultSpaceId,
        }));
      }
      setStatus(
        statusSuccess(
          t("clipper.connectionOk", {
            tokenName: conn.tokenName,
            permission: conn.scopeSummary.permission,
            spacesCount: conn.visibleSpaces.length,
          }),
        ),
      );
    } catch (error) {
      setConnInfo(null);
      setStatus(
        statusError(
          t("clipper.connectionFailed", { error: formatErrorMessage(error, t("common.unknownError")) }),
        ),
      );
    } finally {
      setTesting(false);
    }
  }, [capture.defaultSpaceId, queueAndAi, t]);

  const handleProbeLocalServer = useCallback(async () => {
    setProbing(true);
    setStatus(null);
    try {
      const found = await probeLocalInkadeServers();
      if (found) {
        setConnectionValue("serverUrl", found.serverUrl, {
          shouldDirty: true,
          shouldValidate: true,
        });
        setStatus(statusSuccess(t("clipper.probeLocalFound", { url: found.serverUrl })));
      } else {
        setStatus(statusError(t("clipper.probeLocalNotFound")));
      }
    } finally {
      setProbing(false);
    }
  }, [setConnectionValue, t]);

  const saveAllSettings = useCallback(async () => {
    const connValues = getConnectionValues();
    const aiValues = getAiValues();
    const saved = await saveClipperSettings({
      ...capture,
      serverUrl: normalizeServerUrl(connValues.serverUrl),
      webAppUrl: normalizeServerUrl(connValues.webAppUrl),
      token: connValues.token.trim(),
      aiProvider: {
        enabled: aiValues.aiEnabled,
        kind: aiValues.aiKind,
        baseUrl: normalizeServerUrl(aiValues.aiBaseUrl),
        model: aiValues.aiModel.trim(),
        apiKey: aiValues.aiApiKey.trim(),
      },
    });
    setInkadeLocale(saved.locale);
    setLocale(saved.locale);
    setStatus(statusSuccess(t("clipper.settingsSavedToast")));
  }, [capture, getAiValues, getConnectionValues, setLocale, t]);

  const handleConnectionSubmit = useMemo(
    () => connectionForm.handleSubmit(saveAllSettings),
    [connectionForm, saveAllSettings],
  );

  const handleAiSubmit = useMemo(
    () => aiForm.handleSubmit(saveAllSettings),
    [aiForm, saveAllSettings],
  );

  const updateCapturePatch = useCallback(
    async (nextPatch: Partial<OptionsCaptureSettings>) => {
      setCapture((prev) => ({ ...prev, ...nextPatch }));
      const saved = await saveClipperSettings(nextPatch);
      setInkadeLocale(saved.locale);
      setLocale(saved.locale);
      setStatus(statusSuccess(t("clipper.settingsAutoSavedToast")));
    },
    [setLocale, t],
  );

  return {
    connectionForm,
    watchedServerUrl,
    watchedToken,
    hasValidCredentials: Boolean(watchedServerUrl.trim() && watchedToken.trim()),
    capture,
    spaces,
    tagSuggestions,
    connInfo,
    testing,
    probing,
    status,
    getConnectionValues,
    handleTestConnection,
    handleProbeLocalServer,
    handleConnectionSubmit,
    handleAiSubmit,
    updateCapturePatch,
    ...queueAndAi,
  };
}
