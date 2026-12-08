import {
  isValidDailyDate,
  todayLocalDateString,
  type DocumentId,
  type DocumentSummary,
  type OutlineNode,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDailyOutline,
  useInkadeDocuments,
  useLocalFirstDailyAppend,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { AddIcon } from "@solar-icons/react-native/linear/add";
import { ArrowLeftIcon } from "@solar-icons/react-native/linear/arrow-left";
import { ArrowUpIcon } from "@solar-icons/react-native/linear/arrow-up";
import { CalendarIcon } from "@solar-icons/react-native/linear/calendar";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import {
  MobileHeader,
  type MobileHeaderAction,
} from "../../src/components/native/index.ts";
import { useActiveKeyboardHeight } from "../../src/editor/useActiveKeyboardHeight.ts";
import { DailyDatePickerSheet } from "../../src/features/daily/DailyDatePickerSheet.tsx";
import { DailyFocusTasksCard } from "../../src/features/daily/DailyFocusTasksCard.tsx";
import { DailyOutlineStream } from "../../src/features/daily/DailyOutlineStream.tsx";
import { DailyResurfacingStrip } from "../../src/features/daily/DailyResurfacingStrip.tsx";
import {
  buildSevenDayStrip,
  collectPopulatedDailyDates,
  formatDailyHeaderDate,
  formatWeekdayShort,
  resolveMobileSyncDotStatus,
  type DailyStripDay,
} from "../../src/features/daily/daily-helpers.ts";
import { formatErrorMessage } from "../../src/lib/errors.ts";
import {
  triggerImpactHaptic,
  triggerOutcomeHaptic,
  triggerSelectionHaptic,
} from "../../src/lib/haptics.ts";
import {
  computeFloatingDockClearance,
  FLOATING_DOCK_HEIGHT,
} from "../../src/shell/FloatingCapsuleTabBar.tsx";
import { useAppStore } from "../../src/store/app-store.ts";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../src/theme/tokens.ts";

const EMPTY_DAILY_NODES: readonly OutlineNode[] = [];
const EMPTY_WORKSPACE_DOCS: readonly DocumentSummary[] = [];

function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

interface StripDayVisuals {
  readonly pillBg: string;
  readonly pillBorderWidth: number;
  readonly pillBorderColor: string;
  readonly dayNumColor: string;
  readonly weekdayColor: string;
  readonly dotColor: string;
  readonly dotOpacity: number;
}

function resolveStripDayVisuals(
  day: DailyStripDay,
  isPopulated: boolean,
  theme: MobileTheme,
): StripDayVisuals {
  let pillBg = "transparent";
  let pillBorderWidth = 0;
  let pillBorderColor = "transparent";
  let dayNumColor = theme.colors.foreground;
  let weekdayColor = theme.colors.mutedForeground;

  if (day.isSelected && day.isToday) {
    pillBg = theme.colors.todayFlag;
    dayNumColor = "#FFFFFF";
    weekdayColor = theme.colors.todayFlag;
  } else if (day.isSelected) {
    pillBg = theme.isDark ? theme.colors.elevatedSurface : theme.colors.subtleSurface;
    pillBorderWidth = StyleSheet.hairlineWidth;
    pillBorderColor = theme.colors.surfaceRim;
    dayNumColor = theme.colors.foreground;
    weekdayColor = theme.colors.foreground;
  } else if (day.isToday) {
    dayNumColor = theme.colors.todayFlag;
    weekdayColor = theme.colors.todayFlag;
  }

  let dotColor = "transparent";
  let dotOpacity = 0;
  if (day.isToday && !day.isSelected) {
    dotColor = theme.colors.todayFlag;
    dotOpacity = 1;
  } else if (day.isSelected && isPopulated) {
    dotColor = theme.colors.actionTint;
    dotOpacity = 1;
  } else if (isPopulated) {
    dotColor = theme.colors.mutedForeground;
    dotOpacity = 0.45;
  }

  return {
    pillBg,
    pillBorderWidth,
    pillBorderColor,
    dayNumColor,
    weekdayColor,
    dotColor,
    dotOpacity,
  };
}

export default function NativeDailyTabScreen(): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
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
  const [isAppendFocused, setIsAppendFocused] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const keyboardHeight = useActiveKeyboardHeight();
  const sendBtnScale = useRef(new Animated.Value(0.86)).current;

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
  const dailyNodes = dailyQuery.data?.nodes ?? EMPTY_DAILY_NODES;
  const workspaceDocs = workspaceDocsQuery.data ?? EMPTY_WORKSPACE_DOCS;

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
    if (dailyNodes.length > 0) {
      dates.add(selectedDate);
    }
    return dates;
  }, [dailyNodes.length, selectedDate, workspaceDocs]);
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
  const appendBottomOffset =
    keyboardHeight > 0
      ? keyboardHeight
      : Math.max(insets.bottom, 10) + FLOATING_DOCK_HEIGHT + 12;
  const showFloatingJumpToday = !isViewingToday && keyboardHeight === 0;
  const baseScrollBottomPadding =
    keyboardHeight > 0
      ? keyboardHeight + 80
      : computeFloatingDockClearance(insets.bottom) + 74;
  const scrollBottomPadding = showFloatingJumpToday
    ? baseScrollBottomPadding + 44
    : baseScrollBottomPadding;

  useEffect(() => {
    const target = canSubmit ? 1 : 0.86;
    if (theme.effectiveReducedMotion) {
      sendBtnScale.setValue(target);
      return;
    }
    Animated.spring(sendBtnScale, {
      toValue: target,
      damping: 16,
      stiffness: 380,
      mass: 0.6,
      useNativeDriver: true,
    }).start();
  }, [canSubmit, sendBtnScale, theme.effectiveReducedMotion]);

  const sharpRadii = theme.radii.pill === 0;
  const pillBorderColor = isAppendFocused ? theme.colors.actionTint : theme.colors.surfaceRim;
  const sendIconColor = canSubmit
    ? theme.colors.actionTintOnSolid
    : theme.colors.mutedForeground;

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
            const isPopulated = populatedDates.has(day.isoDate);
            const visuals = resolveStripDayVisuals(day, isPopulated, theme);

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
                      color: visuals.weekdayColor,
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
                      backgroundColor: visuals.pillBg,
                      borderWidth: visuals.pillBorderWidth,
                      borderColor: visuals.pillBorderColor,
                      borderRadius: sharpRadii ? 0 : 11,
                    },
                  ]}
                >
                  <Text
                    maxFontSizeMultiplier={1.2}
                    style={[
                      styles.stripDayNum,
                      theme.typography.tabularNums,
                      {
                        color: visuals.dayNumColor,
                        fontWeight: day.isSelected || day.isToday ? "700" : "500",
                      },
                    ]}
                  >
                    {String(day.dayOfMonth)}
                  </Text>
                </View>
                <View
                  style={[
                    styles.presenceDot,
                    {
                      backgroundColor: visuals.dotColor,
                      opacity: visuals.dotOpacity,
                    },
                  ]}
                />
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.scrollArea}>
        <ScrollView
          style={styles.scroll}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[
            styles.scrollContent,
            {
              paddingHorizontal: theme.spacing.screenX,
              paddingBottom: scrollBottomPadding,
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
            isViewingToday={isViewingToday}
            onOpenTasks={() => router.push("/tasks")}
            onOpenDocument={handleOpenDocument}
          />

          <DailyOutlineStream
            documentId={dailyDoc?.id}
            selectedDate={selectedDate}
            isViewingToday={isViewingToday}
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

        {showFloatingJumpToday ? (
          <Pressable
            testID="daily-jump-today-pill"
            accessibilityRole="button"
            accessibilityLabel={t("daily.jumpToToday")}
            hitSlop={6}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              setSelectedDate(todayIso);
            }}
            style={({ pressed }) => [
              styles.jumpTodayPill,
              {
                left: theme.spacing.screenX,
                bottom: appendBottomOffset + 64,
                backgroundColor: theme.isDark ? theme.colors.elevatedSurface : "#181A20",
                borderRadius: sharpRadii ? 0 : 999,
                borderColor: theme.colors.surfaceRim,
                opacity: pressed ? 0.84 : 1,
                transform: [{ scale: pressed ? pressScale : 1 }],
              },
            ]}
          >
            <ArrowLeftIcon size={14} color="#FFFFFF" />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={styles.jumpTodayPillText}
            >
              {t("daily.jumpToToday")}
            </Text>
          </Pressable>
        ) : null}
      </View>

      <View
        pointerEvents="box-none"
        style={[
          styles.appendOverlay,
          {
            bottom: appendBottomOffset,
          },
        ]}
      >
        <View pointerEvents="none" style={styles.appendTopFade}>
          <Svg width="100%" height="100%">
            <Defs>
              <LinearGradient id="inkade-daily-append-top-fade" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0%" stopColor={theme.colors.canvas} stopOpacity="0" />
                <Stop offset="100%" stopColor={theme.colors.canvas} stopOpacity="1" />
              </LinearGradient>
            </Defs>
            <Rect
              x="0"
              y="0"
              width="100%"
              height="100%"
              fill="url(#inkade-daily-append-top-fade)"
            />
          </Svg>
        </View>

        <View
          style={[
            styles.appendBar,
            {
              backgroundColor: theme.colors.canvas,
              paddingHorizontal: theme.spacing.screenX,
              paddingBottom: keyboardHeight > 0 ? 8 : 6,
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
                opacity: pressed ? 0.8 : 1,
                transform: [{ scale: pressed ? pressScale : 1 }],
              },
            ]}
          >
            <View
              style={[
                styles.captureWell,
                {
                  backgroundColor: theme.colors.subtleSurface,
                  borderRadius: sharpRadii ? 0 : 18,
                  borderWidth: theme.isDark ? StyleSheet.hairlineWidth : 0,
                  borderColor: theme.colors.surfaceRim,
                },
              ]}
            >
              <AddIcon size={20} color={theme.colors.actionTint} />
            </View>
          </Pressable>

          <View
            style={[
              styles.appendCapsule,
              {
                backgroundColor: theme.colors.subtleSurface,
                borderRadius: sharpRadii ? 0 : 22,
                borderColor: pillBorderColor,
              },
            ]}
          >
            <TextInput
              value={draftText}
              onChangeText={setDraftText}
              onFocus={() => setIsAppendFocused(true)}
              onBlur={() => setIsAppendFocused(false)}
              placeholder={
                isViewingToday
                  ? t("mobile.daily.quickAppendPlaceholder")
                  : t("mobile.daily.quickAppendDayPlaceholder")
              }
              placeholderTextColor={theme.colors.mutedForeground}
              cursorColor={theme.colors.actionTint}
              keyboardAppearance={theme.isDark ? "dark" : "light"}
              returnKeyType="send"
              onSubmitEditing={() => void handleQuickAppend()}
              style={[styles.appendInput, { color: theme.colors.foreground }]}
            />

            <Animated.View style={{ transform: [{ scale: sendBtnScale }] }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("mobile.common.save")}
                accessibilityState={{ disabled: !canSubmit }}
                disabled={!canSubmit}
                hitSlop={8}
                onPress={() => void handleQuickAppend()}
                style={({ pressed }) => [
                  styles.innerSendBtn,
                  {
                    backgroundColor: canSubmit ? theme.colors.actionTint : "transparent",
                    borderRadius: sharpRadii ? 0 : 17,
                    opacity: pressed && canSubmit ? 0.85 : 1,
                  },
                ]}
              >
                {dailyAppend.isPending ? (
                  <ActivityIndicator size="small" color={theme.colors.actionTintOnSolid} />
                ) : (
                  <ArrowUpIcon size={18} color={sendIconColor} />
                )}
              </Pressable>
            </Animated.View>
          </View>
        </View>
      </View>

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
  },
  stripRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 4,
  },
  stripDayBtn: {
    flex: 1,
    minHeight: 58,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 2,
    gap: 4,
  },
  stripWeekday: {
    fontSize: 12,
    lineHeight: 15,
  },
  stripDayPill: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
  },
  stripDayNum: {
    fontSize: 14.5,
    lineHeight: 18,
    textAlign: "center",
  },
  presenceDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
  },
  scrollArea: {
    flex: 1,
    position: "relative",
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingTop: 16,
    paddingBottom: 24,
    gap: 24,
  },
  jumpTodayPill: {
    position: "absolute",
    zIndex: 25,
    minHeight: 36,
    paddingHorizontal: 14,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: "#000000",
    shadowOpacity: 0.18,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  jumpTodayPillText: {
    color: "#FFFFFF",
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
  },
  appendOverlay: {
    position: "absolute",
    left: 0,
    right: 0,
    zIndex: 30,
  },
  appendTopFade: {
    width: "100%",
    height: 16,
  },
  appendBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingTop: 6,
  },
  captureBtn: {
    width: 44,
    height: 44,
    marginLeft: -4,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  captureWell: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  appendCapsule: {
    flex: 1,
    minHeight: 42,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 16,
    paddingRight: 4,
    paddingVertical: 4,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  appendInput: {
    flex: 1,
    fontSize: 15.5,
    lineHeight: 20,
    paddingVertical: 6,
  },
  innerSendBtn: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
});
