import {
  isValidDailyDate,
  todayLocalDateString,
  type OutlineNode,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInfiniteInkadeDocuments,
  useInkadeDailyOutline,
  useLocalFirstDailyAppend,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useWorkspaceDocumentPool } from "../../lib/useWorkspaceDocumentPool.ts";
import { useAppStore } from "../../store/app-store.ts";
import {
  buildSevenDayStrip,
  collectPopulatedDailyDates,
  formatDailyHeaderDate,
  resolveMobileSyncDotStatus,
} from "./daily-helpers.ts";

const EMPTY_DAILY_NODES: readonly OutlineNode[] = [];

function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

export function useDailyTabState(rawDateParam: string | string[] | undefined) {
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

  useEffect(() => {
    if (validParamDate) setSelectedDate(validParamDate);
  }, [validParamDate]);

  const syncState = useSyncEngineState();
  const dailyQuery = useInkadeDailyOutline(selectedDate);
  const workspaceDocsQuery = useInfiniteInkadeDocuments({}, { enabled: isConnected });
  const dailyAppend = useLocalFirstDailyAppend();

  const dailyDoc = dailyQuery.data?.document;
  const dailyNodes = dailyQuery.data?.nodes ?? EMPTY_DAILY_NODES;
  const workspaceDocs = useWorkspaceDocumentPool(workspaceDocsQuery.documents);

  const formattedDateLabel = useMemo(
    () => formatDailyHeaderDate(selectedDate, locale),
    [locale, selectedDate],
  );
  const isViewingToday = selectedDate === todayIso;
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
    handleRefresh,
    handleQuickAppend,
  };
}
