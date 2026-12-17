import {
  isValidDailyDate,
  todayLocalDateString,
  type DocumentId,
  type OutlineNode,
  type TemplateId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, type DailyOutlineResponse } from "@inkade/sdk";
import {
  useInfiniteInkadeDocuments,
  useInkadeDailyOutline,
  useInkadeOutlineNodes,
  useInkadeTemplates,
  useLocalFirstDailyAppend,
  useOptionalInkadeSdkContext,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Keyboard } from "react-native";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useWorkspaceDocumentPool } from "../../lib/useWorkspaceDocumentPool.ts";
import { useAppStore } from "../../store/app-store.ts";
import {
  buildSevenDayStrip,
  collectPopulatedDailyDates,
  findPreviousDailyOutlineDoc,
  formatDailyHeaderDate,
  resolveMobileSyncDotStatus,
  selectRolloverTodoNodes,
} from "./daily-helpers.ts";
import { subscribeDailyQuickAppendOpen } from "./daily-quick-append-signal.ts";

const EMPTY_DAILY_NODES: readonly OutlineNode[] = [];

function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

export interface DailyTabStateOptions {
  /**
   * Backgrounded tab screens pass `false` so a tab-level FAB signal can never open the dock while
   * another screen owns the keyboard and first responder.
   */
  readonly quickAppendEnabled?: boolean | undefined;
}

export function useDailyTabState(
  rawDateParam: string | string[] | undefined,
  options: DailyTabStateOptions = {},
) {
  const quickAppendEnabled = options.quickAppendEnabled ?? true;
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isOnline = useAppStore((s) => s.isOnline);
  const isSyncingQueue = useAppStore((s) => s.isSyncingQueue);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const paramDate = firstParam(rawDateParam)?.trim();
  const validParamDate = paramDate && isValidDailyDate(paramDate) ? paramDate : undefined;

  const todayIso = useMemo(() => todayLocalDateString(), []);
  const [selectedDate, setSelectedDate] = useState<string>(() => validParamDate ?? todayIso);
  const [pickerVisible, setPickerVisible] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [quickAppendOpen, setQuickAppendOpen] = useState(false);

  useEffect(() => {
    if (validParamDate) setSelectedDate(validParamDate);
  }, [validParamDate]);

  useEffect(() => {
    if (!quickAppendEnabled) {
      setQuickAppendOpen(false);
      return;
    }
    return subscribeDailyQuickAppendOpen(() => setQuickAppendOpen(true));
  }, [quickAppendEnabled]);

  const closeQuickAppend = useCallback(() => {
    setQuickAppendOpen(false);
  }, []);

  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const syncState = useSyncEngineState();
  const dailyQuery = useInkadeDailyOutline(selectedDate);
  const workspaceDocsQuery = useInfiniteInkadeDocuments({}, { enabled: isConnected });
  const templatesQuery = useInkadeTemplates("outline", { enabled: isConnected });
  const dailyAppend = useLocalFirstDailyAppend();

  const dailyDoc = dailyQuery.data?.document;
  const dailyNodes = dailyQuery.data?.nodes ?? EMPTY_DAILY_NODES;
  const workspaceDocs = useWorkspaceDocumentPool(workspaceDocsQuery.documents);

  const formattedDateLabel = useMemo(
    () => formatDailyHeaderDate(selectedDate, locale),
    [locale, selectedDate],
  );
  const isViewingToday = selectedDate === todayIso;
  const prevOutlineDoc = useMemo(
    () => (isViewingToday ? findPreviousDailyOutlineDoc(workspaceDocs, selectedDate) : null),
    [isViewingToday, selectedDate, workspaceDocs],
  );
  const prevNodesQuery = useInkadeOutlineNodes(prevOutlineDoc?.id, {
    enabled: isConnected && isViewingToday && Boolean(prevOutlineDoc?.id),
  });
  const [dismissedRolloverDocIds, setDismissedRolloverDocIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [dismissedTemplateDocIds, setDismissedTemplateDocIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const rolloverTodos = useMemo(() => {
    if (!isViewingToday || !dailyDoc || !prevOutlineDoc) return EMPTY_DAILY_NODES;
    if (dismissedRolloverDocIds.has(dailyDoc.id)) return EMPTY_DAILY_NODES;
    return selectRolloverTodoNodes(prevNodesQuery.data ?? EMPTY_DAILY_NODES);
  }, [dailyDoc, dismissedRolloverDocIds, isViewingToday, prevNodesQuery.data, prevOutlineDoc]);

  const defaultDailyTemplate = useMemo(
    () => (templatesQuery.data ?? []).find((tpl) => tpl.isDefaultDaily) ?? null,
    [templatesQuery.data],
  );
  const showTemplateBanner = Boolean(
    dailyDoc &&
      defaultDailyTemplate &&
      !dailyQuery.isLoading &&
      dailyNodes.length === 0 &&
      !dismissedTemplateDocIds.has(dailyDoc.id),
  );

  const rolloverMutation = useMutation({
    mutationFn: async (vars: { readonly prevDocId: DocumentId; readonly dailyDocId: DocumentId }) => {
      if (!sdkCtx?.client) {
        throw new Error("Inkade client is not connected");
      }
      return sdkCtx.client.outlineNodes.rollover(vars.prevDocId, vars.dailyDocId);
    },
    onSuccess: (rolled, vars) => {
      setDismissedRolloverDocIds((prev) => new Set(prev).add(vars.dailyDocId));
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(vars.prevDocId) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyPrefix() });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({
        message: t("mobile.daily.rolloverSuccess", { count: rolled.length }),
        tone: "success",
      });
    },
    onError: () => {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: t("mobile.daily.rolloverFailed"), tone: "error" });
    },
  });

  const applyTemplateMutation = useMutation({
    mutationFn: async (vars: { readonly templateId: TemplateId; readonly dailyDocId: DocumentId }) => {
      if (!sdkCtx?.client) {
        throw new Error("Inkade client is not connected");
      }
      return sdkCtx.client.templates.apply(vars.templateId, { dailyDate: selectedDate });
    },
    onSuccess: (res, vars) => {
      setDismissedTemplateDocIds((prev) => new Set(prev).add(vars.dailyDocId));
      const queryKey = inkadeQueryKeys.dailyOutline(selectedDate);
      if (res.nodes) {
        queryClient.setQueryData<DailyOutlineResponse>(queryKey, (prev) =>
          prev ? { ...prev, nodes: res.nodes ?? prev.nodes } : prev,
        );
      } else {
        void queryClient.invalidateQueries({ queryKey });
      }
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("daily.templateApplied"), tone: "success" });
    },
    onError: () => {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: t("daily.templateApplyFailed"), tone: "error" });
    },
  });

  const handleRollover = useCallback((): void => {
    if (!prevOutlineDoc || !dailyDoc || rolloverMutation.isPending) return;
    rolloverMutation.mutate({ prevDocId: prevOutlineDoc.id, dailyDocId: dailyDoc.id });
  }, [dailyDoc, prevOutlineDoc, rolloverMutation]);

  const dismissRollover = useCallback((): void => {
    if (!dailyDoc) return;
    setDismissedRolloverDocIds((prev) => new Set(prev).add(dailyDoc.id));
  }, [dailyDoc]);

  const handleApplyTemplate = useCallback((): void => {
    if (!defaultDailyTemplate || !dailyDoc || applyTemplateMutation.isPending) return;
    applyTemplateMutation.mutate({ templateId: defaultDailyTemplate.id, dailyDocId: dailyDoc.id });
  }, [applyTemplateMutation, dailyDoc, defaultDailyTemplate]);

  const dismissTemplateBanner = useCallback((): void => {
    if (!dailyDoc) return;
    setDismissedTemplateDocIds((prev) => new Set(prev).add(dailyDoc.id));
  }, [dailyDoc]);
  const stripDays = useMemo(
    () => buildSevenDayStrip(selectedDate, todayIso),
    [selectedDate, todayIso],
  );
  const populatedDates = useMemo(() => {
    const dates = collectPopulatedDailyDates(workspaceDocs);
    if (dailyNodes.length > 0) dates.add(selectedDate);
    return dates;
  }, [dailyNodes.length, selectedDate, workspaceDocs]);

  const syncStatus = resolveMobileSyncDotStatus({
    isOnline,
    syncPhase: syncState?.phase,
    conflictCount: syncState?.conflictCount ?? 0,
    isSyncingQueue,
  });

  const handleRefresh = useCallback(async (): Promise<void> => {
    setRefreshing(true);
    try {
      await dailyQuery.refetch();
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    } finally {
      setRefreshing(false);
    }
  }, [dailyQuery, showToast, t]);

  const handleQuickAppend = useCallback(async (): Promise<void> => {
    const clean = draftText.trim();
    if (!clean || dailyAppend.isPending) return;
    setDraftText("");
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    try {
      await dailyAppend.mutateAsync({
        date: selectedDate,
        ...(dailyDoc?.id ? { documentId: dailyDoc.id } : {}),
        input: { contentMarkdown: clean, checked: null },
      });
      setQuickAppendOpen(false);
      Keyboard.dismiss();
    } catch (error) {
      setDraftText(clean);
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  }, [dailyAppend, dailyDoc?.id, draftText, hapticsEnabled, selectedDate, showToast, t]);

  return {
    locale,
    todayIso,
    selectedDate,
    setSelectedDate,
    pickerVisible,
    setPickerVisible,
    draftText,
    setDraftText,
    quickAppendOpen,
    closeQuickAppend,
    refreshing,
    hapticsEnabled,
    dailyDoc,
    dailyNodes,
    dailyLoading: dailyQuery.isLoading,
    dailyAppendPending: dailyAppend.isPending,
    workspaceDocs,
    formattedDateLabel,
    isViewingToday,
    stripDays,
    populatedDates,
    syncStatus,
    rolloverTodos,
    rolloverPending: rolloverMutation.isPending,
    handleRollover,
    dismissRollover,
    defaultDailyTemplate,
    showTemplateBanner,
    applyTemplatePending: applyTemplateMutation.isPending,
    handleApplyTemplate,
    dismissTemplateBanner,
    handleRefresh,
    handleQuickAppend,
  };
}
