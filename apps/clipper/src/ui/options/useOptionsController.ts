import { zodResolver } from "@hookform/resolvers/zod";
import type { Space } from "@inkade/core";
import { setInkadeLocale, useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { inkadeNotifier, type TagSuggestionItem } from "@inkade/ui/composites";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import {
  createClipperSdkClient,
  resolveClipperConnection,
  type ClipperConnectionInfo,
} from "../../core/connection.ts";
import type {
  ClipperConnectionConflict,
  ClipperConnectionDisposition,
  ClipperQuarantineRecoveryRejection,
  ClipperQuarantineSlotSummary,
} from "../../core/connection-gate.ts";
import { probeLocalInkadeServers } from "../../core/local-probe.ts";
import { MAX_QUARANTINE_SLOTS } from "../../core/scope-quarantine.ts";
import { loadOfflineQueueItems } from "../../shared/storage/offline-queue.ts";
import { clearAllPopupDrafts } from "../../shared/storage/popup-draft.ts";
import {
  DEFAULT_CLIPPER_SETTINGS,
  loadClipperSettings,
  normalizeServerUrl,
  saveClipperSettings,
} from "../../shared/storage/settings.ts";
import {
  clearCachedWorkspaceTags,
  loadCachedWorkspaceTags,
} from "../../shared/storage/tag-cache.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { statusError, statusSuccess, type ClipperUiStatus } from "../shared/clipper-ui-helpers.ts";
import {
  CLIPPER_CONNECTION_GATE_UNAVAILABLE,
  downloadClipperScopeBackup,
  requestClipperConnectionChange,
  requestClipperQuarantineDelete,
  requestClipperQuarantineExport,
  requestClipperQuarantineList,
  requestClipperQuarantineRecover,
} from "../shared/connection-change.ts";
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
  const [hasSavedCredentials, setHasSavedCredentials] = useState(false);
  const [testing, setTesting] = useState(false);
  const [probing, setProbing] = useState(false);
  const [connectionConflict, setConnectionConflict] =
    useState<ClipperConnectionConflict | null>(null);
  const [connectionBusy, setConnectionBusy] = useState<ClipperConnectionDisposition | null>(null);
  const [connectionBackupExported, setConnectionBackupExported] = useState(false);
  const [quarantineSlots, setQuarantineSlots] = useState<readonly ClipperQuarantineSlotSummary[]>(
    [],
  );
  const [quarantineMaxSlots, setQuarantineMaxSlots] = useState(MAX_QUARANTINE_SLOTS);
  const [quarantineBusyScopeKey, setQuarantineBusyScopeKey] = useState<string | null>(null);
  const pendingConnectionRef = useRef<{
    readonly serverUrl: string;
    readonly webAppUrl: string;
    readonly token: string;
  } | null>(null);
  const setStatus = useCallback((next: ClipperUiStatus | null) => {
    if (!next) return;
    if (next.kind === "error") {
      inkadeNotifier.error(next.text);
    } else {
      inkadeNotifier.success(next.text);
    }
  }, []);

  const queueAndAi = useOptionsQueueAndAi({
    getCredentials: () => {
      const { serverUrl, token } = getConnectionValues();
      return { serverUrl, token };
    },
    onStatus: setStatus,
  });
  const { aiForm, setOfflineQueue, refreshQueueItems } = queueAndAi;
  const { reset: resetAiForm, getValues: getAiValues } = aiForm;

  const quarantineErrorMessage = useCallback(
    (error: unknown) =>
      error instanceof Error && error.message === CLIPPER_CONNECTION_GATE_UNAVAILABLE
        ? t("clipper.connectionChangeUnavailable")
        : t("clipper.quarantineFailed", {
            error: formatLocalizedClipperError(error, { fallback: t("common.unknownError"), t }),
          }),
    [t],
  );

  const refreshQuarantineSlots = useCallback(async () => {
    try {
      const result = await requestClipperQuarantineList();
      if (!result.ok) {
        setStatus(
          statusError(
            t("clipper.quarantineFailed", {
              error: formatLocalizedClipperError(result.error, {
                fallback: t("common.unknownError"),
                t,
              }),
            }),
          ),
        );
        return;
      }
      setQuarantineSlots(result.slots);
      setQuarantineMaxSlots(result.maxSlots);
    } catch (error) {
      setStatus(statusError(quarantineErrorMessage(error)));
    }
  }, [quarantineErrorMessage, setStatus, t]);

  const hydrateFromSettings = useCallback(
    async (loaded: ClipperSettings) => {
      setHasSavedCredentials(Boolean(loaded.serverUrl.trim() && loaded.token.trim()));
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
          setConnInfo(null);
          setSpaces([]);
          console.warn("[Inkade Clipper] Failed to refresh connection on options load:", err);
        }
      } else {
        setConnInfo(null);
        setSpaces([]);
      }
    },
    [resetAiForm, resetConnectionForm, setLocale],
  );

  useClipperThemeAndStorageSync({
    surfaceThemeOverride: capture.surfaceTheme,
    accentPresetOverride: capture.accentPreset,
    onSettingsExternalChange: hydrateFromSettings,
    onOfflineQueueExternalChange: refreshQueueItems,
    onQuarantineExternalChange: refreshQuarantineSlots,
  });

  useEffect(() => {
    void refreshQuarantineSlots();
  }, [refreshQuarantineSlots]);

  useEffect(() => {
    void (async () => {
      try {
        const [loaded, queueItems, cachedTags] = await Promise.all([
          loadClipperSettings(),
          loadOfflineQueueItems(),
          loadCachedWorkspaceTags(),
        ]);
        setOfflineQueue(queueItems);
        if (cachedTags?.tags) setTagSuggestions(cachedTags.tags);
        await hydrateFromSettings(loaded);
      } catch (err) {
        setStatus(
          statusError(
            formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t }),
          ),
        );
      }
    })();
  }, [hydrateFromSettings, setOfflineQueue, setStatus, t]);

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
          t("clipper.connectionFailed", {
            error: formatLocalizedClipperError(error, { fallback: t("common.unknownError"), t }),
          }),
        ),
      );
    } finally {
      setTesting(false);
    }
  }, [capture.defaultSpaceId, queueAndAi, setStatus, t]);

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
    } catch (err) {
      setStatus(
        statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })),
      );
    } finally {
      setProbing(false);
    }
  }, [setConnectionValue, setStatus, t]);

  const submitConnectionChange = useCallback(
    async (disposition: ClipperConnectionDisposition) => {
      const pending =
        pendingConnectionRef.current ??
        (() => {
          const values = getConnectionValues();
          return {
            serverUrl: normalizeServerUrl(values.serverUrl),
            webAppUrl: normalizeServerUrl(values.webAppUrl),
            token: values.token.trim(),
          };
        })();
      setConnectionBusy(disposition);
      try {
        const result = await requestClipperConnectionChange({ ...pending, disposition });
        if (!result.ok) {
          setStatus(
            statusError(
              t("clipper.connectionChangeFailed", {
                error: formatLocalizedClipperError(result.error, {
                  fallback: t("common.unknownError"),
                  t,
                }),
              }),
            ),
          );
          return;
        }
        if (result.status === "conflict") {
          pendingConnectionRef.current = pending;
          setConnectionConflict(result.conflict);
          setConnectionBackupExported(false);
          return;
        }
        if (result.status === "export") {
          pendingConnectionRef.current = pending;
          downloadClipperScopeBackup(result.backup);
          setConnectionConflict(result.conflict);
          setConnectionBackupExported(true);
          setStatus(statusSuccess(t("clipper.connectionChangeBackupExported")));
          return;
        }

        // Applied (or a no-op): the background already wrote the settings atomically.
        pendingConnectionRef.current = null;
        setConnectionConflict(null);
        setConnectionBackupExported(false);
        await hydrateFromSettings(result.settings);
        await Promise.all([refreshQueueItems(), refreshQuarantineSlots()]);
        if (result.restored && (result.restored.queue > 0 || result.restored.drafts > 0)) {
          setStatus(
            statusSuccess(
              t("clipper.connectionChangeRestored", {
                queue: result.restored.queue,
                drafts: result.restored.drafts,
              }),
            ),
          );
          return;
        }
        if (result.status === "applied" && result.disposition === "archive" && result.affected) {
          setStatus(
            statusSuccess(t("clipper.connectionChangeArchived", { count: result.affected.total })),
          );
          return;
        }
        if (result.status === "applied" && result.disposition === "migrate" && result.affected) {
          setStatus(
            statusSuccess(t("clipper.connectionChangeMigrated", { count: result.affected.total })),
          );
          return;
        }
        if (result.status === "applied" && result.disposition === "discard" && result.affected) {
          setStatus(
            statusSuccess(t("clipper.connectionChangeDiscarded", { count: result.affected.total })),
          );
          return;
        }
        setStatus(statusSuccess(t("clipper.settingsSavedToast")));
      } catch (error) {
        const message =
          error instanceof Error && error.message === CLIPPER_CONNECTION_GATE_UNAVAILABLE
            ? t("clipper.connectionChangeUnavailable")
            : t("clipper.connectionChangeFailed", {
                error: formatLocalizedClipperError(error, {
                  fallback: t("common.unknownError"),
                  t,
                }),
              });
        setStatus(statusError(message));
      } finally {
        setConnectionBusy(null);
      }
    },
    [getConnectionValues, hydrateFromSettings, refreshQuarantineSlots, refreshQueueItems, setStatus, t],
  );

  const handleConnectionDecision = useCallback(
    (disposition: ClipperConnectionDisposition) => {
      void submitConnectionChange(disposition);
    },
    [submitConnectionChange],
  );

  const handleConnectionDialogCancel = useCallback(() => {
    if (connectionBusy) return;
    pendingConnectionRef.current = null;
    setConnectionConflict(null);
    setConnectionBackupExported(false);
  }, [connectionBusy]);

  const handleConnectionSubmit = useMemo(
    () => connectionForm.handleSubmit(() => submitConnectionChange("inspect")),
    [connectionForm, submitConnectionChange],
  );

  const saveAiSettings = useCallback(async () => {
    try {
      const aiValues = getAiValues();
      const saved = await saveClipperSettings({
        aiProvider: {
          enabled: aiValues.aiEnabled,
          kind: aiValues.aiKind,
          baseUrl: normalizeServerUrl(aiValues.aiBaseUrl),
          model: aiValues.aiModel.trim(),
          apiKey: aiValues.aiApiKey.trim(),
        },
      });
      resetAiForm({
        aiEnabled: saved.aiProvider.enabled,
        aiKind: saved.aiProvider.kind,
        aiBaseUrl: saved.aiProvider.baseUrl,
        aiModel: saved.aiProvider.model,
        aiApiKey: saved.aiProvider.apiKey,
      });
      setStatus(statusSuccess(t("clipper.settingsSavedToast")));
    } catch (err) {
      setStatus(
        statusError(
          formatLocalizedClipperError(err, {
            fallback: t("common.unknownError"),
            isWriteOperation: true,
            t,
          }),
        ),
      );
    }
  }, [getAiValues, resetAiForm, setStatus, t]);

  const handleAiSubmit = useMemo(
    () => aiForm.handleSubmit(saveAiSettings),
    [aiForm, saveAiSettings],
  );

  const captureRef = useRef<OptionsCaptureSettings>(capture);
  useEffect(() => {
    captureRef.current = capture;
  }, [capture]);

  const updateCapturePatch = useCallback(
    async (nextPatch: Partial<OptionsCaptureSettings>) => {
      const prevCapture = captureRef.current;
      const rollbackPatch: Partial<OptionsCaptureSettings> = {};
      for (const key of Object.keys(nextPatch) as Array<keyof OptionsCaptureSettings>) {
        (rollbackPatch as Record<string, unknown>)[key] = prevCapture[key];
      }
      setCapture((prev) => ({ ...prev, ...nextPatch }));
      try {
        const saved = await saveClipperSettings(nextPatch);
        setInkadeLocale(saved.locale);
        setLocale(saved.locale);
        setStatus(statusSuccess(t("clipper.settingsAutoSavedToast")));
      } catch (err) {
        setCapture((curr) => ({ ...curr, ...rollbackPatch }));
        setStatus(
          statusError(
            formatLocalizedClipperError(err, {
              fallback: t("common.unknownError"),
              isWriteOperation: true,
              t,
            }),
          ),
        );
      }
    },
    [setLocale, setStatus, t],
  );

  const handleClearTagCache = useCallback(async () => {
    try {
      await clearCachedWorkspaceTags();
      setTagSuggestions([]);
      setStatus(statusSuccess(t("clipper.optionsCacheClearedToast")));
    } catch (err) {
      setStatus(
        statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })),
      );
    }
  }, [setStatus, t]);

  const handleClearDrafts = useCallback(async () => {
    try {
      await clearAllPopupDrafts();
      setStatus(statusSuccess(t("clipper.optionsCacheClearedToast")));
    } catch (err) {
      setStatus(
        statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })),
      );
    }
  }, [setStatus, t]);

  const quarantineRecoveryMessage = useCallback(
    (reason: ClipperQuarantineRecoveryRejection) => {
      switch (reason) {
        case "not-configured":
          return t("clipper.quarantineRecoverBlockedNotConfigured");
        case "slot-not-found":
          return t("clipper.quarantineRecoverBlockedSlotNotFound");
        case "active-identity-unverified":
          return t("clipper.quarantineRecoverBlockedActiveIdentityUnverified");
        case "read-only":
          return t("clipper.quarantineRecoverBlockedReadOnly");
        case "slot-identity-unknown":
          return t("clipper.quarantineRecoverBlockedSlotIdentityUnknown");
        case "principal-mismatch":
          return t("clipper.quarantineRecoverBlockedPrincipalMismatch");
        case "workspace-mismatch":
          return t("clipper.quarantineRecoverBlockedWorkspaceMismatch");
      }
    },
    [t],
  );

  const handleQuarantineExport = useCallback(
    async (scopeKey: string) => {
      setQuarantineBusyScopeKey(scopeKey);
      try {
        const result = await requestClipperQuarantineExport(scopeKey);
        if (!result.ok) {
          const message =
            "reason" in result
              ? quarantineRecoveryMessage(result.reason)
              : t("clipper.quarantineFailed", {
                  error: formatLocalizedClipperError(result.error, {
                    fallback: t("common.unknownError"),
                    t,
                  }),
                });
          setStatus(statusError(message));
          return;
        }
        downloadClipperScopeBackup(result.backup);
        setStatus(statusSuccess(t("clipper.quarantineExportedToast")));
      } catch (error) {
        setStatus(statusError(quarantineErrorMessage(error)));
      } finally {
        setQuarantineBusyScopeKey(null);
      }
    },
    [quarantineErrorMessage, quarantineRecoveryMessage, setStatus, t],
  );

  const handleQuarantineDelete = useCallback(
    async (scopeKey: string) => {
      setQuarantineBusyScopeKey(scopeKey);
      try {
        const result = await requestClipperQuarantineDelete(scopeKey);
        if (!result.ok) {
          const message =
            "reason" in result
              ? quarantineRecoveryMessage(result.reason)
              : t("clipper.quarantineFailed", {
                  error: formatLocalizedClipperError(result.error, {
                    fallback: t("common.unknownError"),
                    t,
                  }),
                });
          setStatus(statusError(message));
          return;
        }
        setQuarantineSlots(result.slots);
        setQuarantineMaxSlots(result.maxSlots);
        if (!result.deleted) {
          setStatus(statusError(t("clipper.quarantineNotFound")));
          return;
        }
        setStatus(statusSuccess(t("clipper.quarantineDeleteToast")));
      } catch (error) {
        setStatus(statusError(quarantineErrorMessage(error)));
      } finally {
        setQuarantineBusyScopeKey(null);
      }
    },
    [quarantineErrorMessage, quarantineRecoveryMessage, setStatus, t],
  );

  const handleQuarantineRecover = useCallback(
    async (scopeKey: string) => {
      setQuarantineBusyScopeKey(scopeKey);
      try {
        const result = await requestClipperQuarantineRecover(scopeKey);
        if (!result.ok) {
          const message =
            "reason" in result
              ? quarantineRecoveryMessage(result.reason)
              : t("clipper.quarantineFailed", {
                  error: formatLocalizedClipperError(result.error, {
                    fallback: t("common.unknownError"),
                    t,
                  }),
                });
          setStatus(statusError(message));
          return;
        }
        setQuarantineSlots(result.slots);
        setQuarantineMaxSlots(result.maxSlots);
        await refreshQueueItems();
        setStatus(
          statusSuccess(
            t("clipper.quarantineRecoverToast", {
              queue: result.restored.queue,
              drafts: result.restored.drafts,
            }),
          ),
        );
      } catch (error) {
        setStatus(statusError(quarantineErrorMessage(error)));
      } finally {
        setQuarantineBusyScopeKey(null);
      }
    },
    [quarantineErrorMessage, quarantineRecoveryMessage, refreshQueueItems, setStatus, t],
  );

  const hasValidCredentials = Boolean(watchedServerUrl.trim() && watchedToken.trim());
  // Recovery must target the already saved, live-verified connection. A dirty form still holds
  // unsaved credentials, so it cannot authorize moving another identity's sealed artifacts.
  const canRecoverQuarantine =
    hasValidCredentials && connInfo !== null && !connectionForm.formState.isDirty;

  // Stable identity: `options.tsx` wires `controller` into an event-listener `useEffect` dep list,
  // so a fresh object per render tore down and re-bound every DOM listener on each keystroke.
  return useMemo(
    () => ({
      connectionForm,
      watchedServerUrl,
      watchedToken,
      hasValidCredentials,
      hasSavedCredentials,
      canRecoverQuarantine,
      quarantineSlots,
      quarantineMaxSlots,
      quarantineBusyScopeKey,
      handleQuarantineExport,
      handleQuarantineDelete,
      handleQuarantineRecover,
      capture,
      spaces,
      tagSuggestions,
      connInfo,
      testing,
      probing,
      getConnectionValues,
      handleTestConnection,
      handleProbeLocalServer,
      handleConnectionSubmit,
      handleConnectionDecision,
      handleConnectionDialogCancel,
      connectionConflict,
      connectionBusy,
      connectionBackupExported,
      handleAiSubmit,
      handleClearTagCache,
      handleClearDrafts,
      updateCapturePatch,
      setStatus,
      ...queueAndAi,
    }),
    [
      connectionForm,
      watchedServerUrl,
      watchedToken,
      hasValidCredentials,
      hasSavedCredentials,
      canRecoverQuarantine,
      quarantineSlots,
      quarantineMaxSlots,
      quarantineBusyScopeKey,
      handleQuarantineExport,
      handleQuarantineDelete,
      handleQuarantineRecover,
      capture,
      spaces,
      tagSuggestions,
      connInfo,
      testing,
      probing,
      getConnectionValues,
      handleTestConnection,
      handleProbeLocalServer,
      handleConnectionSubmit,
      handleConnectionDecision,
      handleConnectionDialogCancel,
      connectionConflict,
      connectionBusy,
      connectionBackupExported,
      handleAiSubmit,
      handleClearTagCache,
      handleClearDrafts,
      updateCapturePatch,
      setStatus,
      queueAndAi,
    ],
  );
}
