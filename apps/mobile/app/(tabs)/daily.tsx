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
import {
  triggerImpactHaptic,
  triggerOutcomeHaptic,
  triggerSelectionHaptic,
} from "../../src/lib/haptics.ts";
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

  const formattedDateLabel = useMemo(
    () => formatDailyHeaderDate(selectedDate, locale),
    [locale, selectedDate],
  );
  const isViewingToday = selectedDate === todayIso;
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
        icon: <CalendarIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.daily.calendarPicker"),
        onPress: () => {
          void triggerSelectionHaptic(hapticsEnabled);
          setPickerVisible(true);
        },
      },
      {
        key: "search",
        icon: <MagnifierIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.search.title"),
        onPress: () => {
          void triggerSelectionHaptic(hapticsEnabled);
          router.push("/search");
        },
      },
    ],
    [hapticsEnabled, t, theme.colors.statusIconForeground],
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
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.canvas }]}>
      <MobileHeader
        variant="root"
        bordered={false}
        title={isViewingToday ? t("mobile.daily.today") : formattedDateLabel}
        subtitle={isViewingToday ? formattedDateLabel : selectedDate}
        syncStatus={syncStatus}
        actions={headerActions}
      />

      <View
        style={[
          styles.stripContainer,
          {
            paddingHorizontal: theme.spacing.screenX,
            backgroundColor: theme.colors.canvas,
            borderBottomColor: theme.colors.hairline,
          },
        ]}
      >
        <View accessibilityLabel={t("daily.weekStripAria")} style={styles.stripRow}>
          {stripDays.map((day) => {
            const weekdayText = formatWeekdayShort(day.weekdayIndex, locale);
            const dayBg = day.isSelected ? theme.colors.actionTint : "transparent";
            let dayNumColor = theme.colors.foreground;
            if (day.isSelected) {
              dayNumColor = theme.colors.actionTintOnSolid;
            } else if (day.isToday) {
              dayNumColor = theme.colors.todayFlag;
            }
            let weekdayColor = theme.colors.mutedForeground;
            if (day.isSelected) {
              weekdayColor = theme.colors.actionTint;
            } else if (day.isToday) {
              weekdayColor = theme.colors.todayFlag;
            }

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
                  { opacity: pressed ? 0.72 : 1 },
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
                      borderRadius: theme.radii.pill === 0 ? 0 : 19,
                    },
                  ]}
                >
                  <Text
                    maxFontSizeMultiplier={1.2}
                    style={[
                      styles.stripDayNum,
                      theme.typography.tabularNums,
                      {
                        color: dayNumColor,
                        fontWeight: day.isSelected || day.isToday ? "700" : "500",
                      },
                    ]}
                  >
                    {String(day.dayOfMonth)}
                  </Text>
                </View>
                <View
                  style={[
                    styles.todayDot,
                    {
                      backgroundColor:
                        day.isToday && !day.isSelected ? theme.colors.todayFlag : "transparent",
                    },
                  ]}
                />
              </Pressable>
            );
          })}
        </View>

        {!isViewingToday ? (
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
            paddingBottom: keyboardHeight > 0 ? keyboardHeight + 24 : 28,
          },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void handleRefresh()}
            tintColor={theme.colors.actionTint}
          />
        }
      >
        <DailyFocusTasksCard
          selectedDate={selectedDate}
          todayDate={todayIso}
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
              backgroundColor: theme.colors.canvas,
              borderTopColor: theme.colors.hairline,
              paddingHorizontal: theme.spacing.screenX,
            },
          ]}
        >
          <Pressable
            testID="daily-open-full-capture-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.capture.title")}
            accessibilityHint={t("mobile.capture.quickHint")}
            hitSlop={4}
            delayLongPress={380}
            onPress={() => {
              void triggerImpactHaptic(hapticsEnabled, "light");
              router.push("/capture?target=daily");
            }}
            onLongPress={() => {
              void triggerImpactHaptic(hapticsEnabled, "medium");
              router.push("/capture?target=daily&voice=1");
            }}
            style={({ pressed }) => [
              styles.captureBtn,
              {
                backgroundColor: pressed ? theme.colors.subtleSurface : "transparent",
                borderRadius: theme.radii.pill === 0 ? 0 : 22,
                opacity: pressed ? 0.8 : 1,
                transform: [{ scale: pressed ? pressScale : 1 }],
              },
            ]}
          >
            <AddIcon size={22} color={theme.colors.actionTint} />
          </Pressable>

          <View
            style={[
              styles.appendInputWrap,
              {
                backgroundColor: theme.colors.subtleSurface,
                borderRadius: theme.radii.pill === 0 ? 0 : 22,
              },
            ]}
          >
            <TextInput
              value={draftText}
              onChangeText={setDraftText}
              placeholder={t("mobile.daily.quickAppendPlaceholder")}
              placeholderTextColor={theme.colors.mutedForeground}
              cursorColor={theme.colors.actionTint}
              keyboardAppearance={theme.isDark ? "dark" : "light"}
              returnKeyType="send"
              onSubmitEditing={() => void handleQuickAppend()}
              style={[styles.appendInput, { color: theme.colors.foreground }]}
            />
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.common.save")}
            accessibilityState={{ disabled: !canSubmit }}
            disabled={!canSubmit}
            hitSlop={4}
            onPress={() => void handleQuickAppend()}
            style={({ pressed }) => [
              styles.sendBtn,
              {
                backgroundColor: canSubmit ? theme.colors.actionTint : theme.colors.subtleSurface,
                borderRadius: theme.radii.pill === 0 ? 0 : 22,
                opacity: pressed && canSubmit ? 0.85 : 1,
                transform: [{ scale: pressed && canSubmit ? pressScale : 1 }],
              },
            ]}
          >
            {dailyAppend.isPending ? (
              <ActivityIndicator size="small" color={theme.colors.actionTintOnSolid} />
            ) : (
              <ArrowUpIcon
                size={20}
                color={
                  canSubmit ? theme.colors.actionTintOnSolid : theme.colors.statusIconForeground
                }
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
    paddingTop: 2,
    paddingBottom: 8,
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
    gap: 3,
  },
  stripWeekday: {
    fontSize: 12.5,
    lineHeight: 16,
  },
  stripDayPill: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
  },
  stripDayNum: {
    fontSize: 15,
    lineHeight: 19,
    textAlign: "center",
  },
  todayDot: {
    width: 4.5,
    height: 4.5,
    borderRadius: 2.5,
  },
  jumpTodayWrap: {
    alignItems: "flex-start",
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingTop: 14,
    paddingBottom: 28,
    gap: 22,
  },
  appendBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  captureBtn: {
    width: 44,
    height: 44,
    marginLeft: -6,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  appendInputWrap: {
    flex: 1,
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  appendInput: {
    fontSize: 15.5,
    lineHeight: 21,
    paddingVertical: 8,
  },
  sendBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
});
