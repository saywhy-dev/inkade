import { isValidDailyDate, todayLocalDateString, type DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDailyOutline,
  useInkadeDocuments,
  useLocalFirstDailyAppend,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { AddIcon } from "@solar-icons/react-native/linear/add";
import { ArrowUpIcon } from "@solar-icons/react-native/linear/arrow-up";
import { CalendarIcon } from "@solar-icons/react-native/linear/calendar";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  MobileChip,
  MobileHeader,
  type MobileHeaderAction,
} from "../../src/components/native/index.ts";
import { useActiveKeyboardHeight } from "../../src/editor/useActiveKeyboardHeight.ts";
import { KeyboardStickyAdapter } from "../../src/features/capture/KeyboardStickyAdapter.tsx";
import { DailyDatePickerSheet } from "../../src/features/daily/DailyDatePickerSheet.tsx";
import { DailyFocusTasksCard } from "../../src/features/daily/DailyFocusTasksCard.tsx";
import { DailyOutlineStream } from "../../src/features/daily/DailyOutlineStream.tsx";
import { DailyResurfacingStrip } from "../../src/features/daily/DailyResurfacingStrip.tsx";
import {
  buildSevenDayStrip,
  formatDailyHeaderDate,
  formatWeekdayShort,
  resolveMobileSyncDotStatus,
} from "../../src/features/daily/daily-helpers.ts";
import { formatErrorMessage } from "../../src/lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../src/lib/haptics.ts";
import { useAppStore } from "../../src/store/app-store.ts";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";

function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

export default function NativeDailyTabScreen(): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const { theme } = useMobileTheme();
  const isOnline = useAppStore((s) => s.isOnline);
  const isSyncingQueue = useAppStore((s) => s.isSyncingQueue);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const params = useLocalSearchParams<{ readonly date?: string | string[] }>();
  const paramDate = firstParam(params.date)?.trim();
  const validParamDate = paramDate && isValidDailyDate(paramDate) ? paramDate : undefined;

  const todayIso = useMemo(() => todayLocalDateString(), []);
  const [selectedDate, setSelectedDate] = useState<string>(() => validParamDate ?? todayIso);
  const [pickerVisible, setPickerVisible] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [inputFocused, setInputFocused] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const keyboardHeight = useActiveKeyboardHeight();

  useEffect(() => {
    if (validParamDate) {
      setSelectedDate(validParamDate);
    }
  }, [validParamDate]);

  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const syncState = useSyncEngineState();
  const dailyQuery = useInkadeDailyOutline(selectedDate);
  const workspaceDocsQuery = useInkadeDocuments({ limit: 200 }, { enabled: isConnected });
  const dailyAppend = useLocalFirstDailyAppend();

  const dailyDoc = dailyQuery.data?.document;
  const dailyNodes = dailyQuery.data?.nodes ?? [];
  const workspaceDocs = workspaceDocsQuery.data ?? [];

  const headerTitle = useMemo(
    () => formatDailyHeaderDate(selectedDate, locale),
    [locale, selectedDate],
  );
  const stripDays = useMemo(
    () => buildSevenDayStrip(selectedDate, todayIso),
    [selectedDate, todayIso],
  );
  const syncStatus = resolveMobileSyncDotStatus({
    isOnline,
    syncPhase: syncState?.phase,
    conflictCount: syncState?.conflictCount ?? 0,
    isSyncingQueue,
  });

  const headerActions = useMemo<readonly MobileHeaderAction[]>(
    () => [
      {
        key: "calendar",
        icon: <CalendarIcon size={21} color={theme.colors.foreground} />,
        accessibilityLabel: t("mobile.daily.calendarPicker"),
        onPress: () => {
          void triggerSelectionHaptic(hapticsEnabled);
          setPickerVisible(true);
        },
      },
      {
        key: "search",
        icon: <MagnifierIcon size={21} color={theme.colors.foreground} />,
        accessibilityLabel: t("mobile.search.title"),
        onPress: () => {
          void triggerSelectionHaptic(hapticsEnabled);
          router.push("/search");
        },
      },
    ],
    [hapticsEnabled, t, theme.colors.foreground],
  );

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

  const handleOpenDocument = useCallback((documentId: DocumentId): void => {
    router.push(`/doc/${documentId}`);
  }, []);

  const handleOpenWikilink = useCallback((target: string): void => {
    router.push({ pathname: "/search", params: { q: target } });
  }, []);

  const handleClickTag = useCallback((tag: string): void => {
    router.push({ pathname: "/search", params: { q: `#${tag}` } });
  }, []);

  const handleQuickAppend = useCallback(async (): Promise<void> => {
    const clean = draftText.trim();
    if (!clean || dailyAppend.isPending) return;

    setDraftText("");
    void triggerOutcomeHaptic(hapticsEnabled, "success");

    try {
      await dailyAppend.mutateAsync({
        date: selectedDate,
        ...(dailyDoc?.id ? { documentId: dailyDoc.id } : {}),
        input: {
          contentMarkdown: clean,
          checked: null,
        },
      });
    } catch (error) {
      setDraftText(clean);
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  }, [dailyAppend, dailyDoc?.id, draftText, hapticsEnabled, selectedDate, showToast, t]);

  const canSubmit = draftText.trim().length > 0 && !dailyAppend.isPending;

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.ground }]}>
      <MobileHeader
        variant="root"
        title={headerTitle}
        subtitle={selectedDate === todayIso ? t("mobile.daily.today") : selectedDate}
        syncStatus={syncStatus}
        actions={headerActions}
      />

      <View
        style={[
          styles.stripContainer,
          {
            paddingHorizontal: theme.spacing.screenX,
            borderBottomColor: theme.colors.border,
          },
        ]}
      >
        <View accessibilityLabel={t("daily.weekStripAria")} style={styles.stripRow}>
          {stripDays.map((day) => {
            const weekdayText = formatWeekdayShort(day.weekdayIndex, locale);
            const dayBg = day.isSelected ? theme.colors.primary : "transparent";
            let dayNumColor = theme.colors.foreground;
            if (day.isSelected) {
              dayNumColor = theme.colors.onPrimary;
            } else if (day.isToday) {
              dayNumColor = theme.colors.primary;
            }
            const weekdayColor =
              day.isSelected || day.isToday ? theme.colors.primary : theme.colors.mutedForeground;

            return (
              <Pressable
                key={day.isoDate}
                accessibilityRole="button"
                accessibilityLabel={day.isoDate}
                accessibilityState={{ selected: day.isSelected }}
                onPress={() => {
                  void triggerSelectionHaptic(hapticsEnabled);
                  setSelectedDate(day.isoDate);
                }}
                style={({ pressed }) => [
                  styles.stripDayBtn,
                  { opacity: pressed ? 0.78 : 1 },
                ]}
              >
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.15}
                  style={[
                    styles.stripWeekday,
                    {
                      color: weekdayColor,
                      fontWeight: day.isSelected || day.isToday ? "600" : "500",
                    },
                  ]}
                >
                  {weekdayText}
                </Text>
                <View
                  style={[
                    styles.stripDayPill,
                    {
                      backgroundColor: dayBg,
                      borderRadius: theme.radii.pill === 0 ? 0 : 20,
                      borderColor:
                        day.isToday && !day.isSelected ? theme.colors.primary : "transparent",
                      borderWidth: day.isToday && !day.isSelected ? 1.5 : 0,
                    },
                  ]}
                >
                  <Text
                    maxFontSizeMultiplier={1.2}
                    style={[
                      styles.stripDayNum,
                      {
                        color: dayNumColor,
                        fontWeight: day.isSelected || day.isToday ? "700" : "600",
                      },
                    ]}
                  >
                    {String(day.dayOfMonth)}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>

        {selectedDate !== todayIso ? (
          <View style={styles.jumpTodayWrap}>
            <MobileChip
              label={t("daily.jumpToToday")}
              tone="accent"
              onPress={() => setSelectedDate(todayIso)}
            />
          </View>
        ) : null}
      </View>

      <ScrollView
        style={styles.scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingHorizontal: theme.spacing.screenX,
            paddingBottom: keyboardHeight > 0 ? keyboardHeight + 24 : 24,
          },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void handleRefresh()}
            tintColor={theme.colors.primary}
          />
        }
      >
        <DailyFocusTasksCard
          selectedDate={selectedDate}
          onOpenTasks={() => router.push("/tasks")}
          onOpenDocument={handleOpenDocument}
        />

        <DailyOutlineStream
          documentId={dailyDoc?.id}
          selectedDate={selectedDate}
          nodes={dailyNodes}
          isLoading={dailyQuery.isLoading}
          onOpenFullEdit={handleOpenDocument}
          onOpenWikilink={handleOpenWikilink}
          onClickTag={handleClickTag}
        />

        <DailyResurfacingStrip
          documentId={dailyDoc?.id}
          workspaceDocs={workspaceDocs}
          todayDate={todayIso}
          onOpenDocument={handleOpenDocument}
        />
      </ScrollView>

      <KeyboardStickyAdapter offset={{ closed: 0, opened: 0 }}>
        <View
          style={[
            styles.appendBar,
            {
              backgroundColor: theme.colors.background,
              borderTopWidth: Math.max(StyleSheet.hairlineWidth, theme.borderWidth),
              borderTopColor: theme.colors.border,
              paddingHorizontal: theme.spacing.screenX,
            },
          ]}
        >
          <Pressable
            testID="daily-open-full-capture-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.capture.title")}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              router.push("/capture?target=daily");
            }}
            style={({ pressed }) => [
              styles.fullCaptureBtn,
              {
                backgroundColor: theme.colors.card,
                borderColor: theme.colors.input,
                borderWidth: theme.borderWidth,
                borderRadius: theme.radii.pill === 0 ? 0 : 24,
                opacity: pressed ? 0.78 : 1,
              },
            ]}
          >
            <AddIcon size={22} color={theme.colors.foreground} />
          </Pressable>

          <View
            style={[
              styles.appendInputWrap,
              {
                backgroundColor: theme.colors.card,
                borderColor: inputFocused ? theme.colors.primary : theme.colors.input,
                borderWidth: theme.borderWidth,
                borderRadius: theme.radii.control,
              },
            ]}
          >
            <TextInput
              value={draftText}
              onChangeText={setDraftText}
              placeholder={t("mobile.daily.quickAppendPlaceholder")}
              placeholderTextColor={theme.colors.mutedForeground}
              cursorColor={theme.colors.primary}
              keyboardAppearance={theme.isDark ? "dark" : "light"}
              returnKeyType="send"
              onFocus={() => setInputFocused(true)}
              onBlur={() => setInputFocused(false)}
              onSubmitEditing={() => void handleQuickAppend()}
              style={[styles.appendInput, { color: theme.colors.foreground }]}
            />
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.common.save")}
            accessibilityState={{ disabled: !canSubmit }}
            disabled={!canSubmit}
            onPress={() => void handleQuickAppend()}
            style={({ pressed }) => [
              styles.sendBtn,
              {
                backgroundColor: canSubmit ? theme.colors.primary : theme.colors.muted,
                borderRadius: theme.radii.pill === 0 ? 0 : 24,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            {dailyAppend.isPending ? (
              <ActivityIndicator size="small" color={theme.colors.onPrimary} />
            ) : (
              <ArrowUpIcon
                size={21}
                color={canSubmit ? theme.colors.onPrimary : theme.colors.mutedForeground}
              />
            )}
          </Pressable>
        </View>
      </KeyboardStickyAdapter>

      <DailyDatePickerSheet
        visible={pickerVisible}
        selectedDate={selectedDate}
        todayDate={todayIso}
        documents={workspaceDocs}
        onSelectDate={setSelectedDate}
        onClose={() => setPickerVisible(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  stripContainer: {
    paddingTop: 4,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  stripRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 4,
  },
  stripDayBtn: {
    flex: 1,
    minHeight: 62,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 2,
    gap: 4,
  },
  stripWeekday: {
    fontSize: 13,
    lineHeight: 17,
  },
  stripDayPill: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  stripDayNum: {
    fontSize: 15,
    lineHeight: 19,
    textAlign: "center",
  },
  jumpTodayWrap: {
    alignItems: "flex-start",
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingTop: 14,
    paddingBottom: 24,
    gap: 18,
  },
  appendBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  fullCaptureBtn: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  appendInputWrap: {
    flex: 1,
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 13,
  },
  appendInput: {
    fontSize: 16,
    lineHeight: 22,
    paddingVertical: 8,
  },
  sendBtn: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
});
