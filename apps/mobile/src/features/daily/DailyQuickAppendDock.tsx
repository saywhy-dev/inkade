import { useInkadeTranslation } from "@inkade/i18n";
import { AddIcon } from "@solar-icons/react-native/linear/add";
import { ArrowLeftIcon } from "@solar-icons/react-native/linear/arrow-left";
import { ArrowUpIcon } from "@solar-icons/react-native/linear/arrow-up";
import { CloseCircleIcon } from "@solar-icons/react-native/linear/close-circle";
import { router } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Animated, Keyboard, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import { triggerImpactHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import {
  computeFloatingDockClearance,
  FLOATING_DOCK_HEIGHT,
} from "../../shell/tab-fab-visibility.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface DailyQuickAppendDockProps {
  readonly draftText: string;
  readonly isViewingToday: boolean;
  readonly isPending: boolean;
  readonly keyboardHeight: number;
  readonly appendBottomOffset: number;
  readonly hapticsEnabled: boolean;
  readonly onChangeDraftText: (text: string) => void;
  readonly onSubmit: () => void;
  readonly onDismiss: () => void;
}

export interface DailyJumpTodayPillProps {
  readonly bottomOffset: number;
  readonly hapticsEnabled: boolean;
  readonly onJumpToday: () => void;
}

export interface DailyDockMetrics {
  readonly appendBottomOffset: number;
  readonly scrollBottomPadding: number;
  readonly jumpTodayBottomOffset: number;
}

export function computeDailyDockMetrics(
  bottomInset: number,
  keyboardHeight: number,
  quickAppendOpen: boolean,
  isViewingToday: boolean,
): DailyDockMetrics {
  const appendBottomOffset =
    keyboardHeight > 0 ? keyboardHeight : Math.max(bottomInset, 10) + FLOATING_DOCK_HEIGHT + 12;
  const basePadding = computeFloatingDockClearance(bottomInset);
  let scrollBottomPadding = basePadding + (!isViewingToday ? 44 : 0);
  if (keyboardHeight > 0) scrollBottomPadding = keyboardHeight + 80;
  else if (quickAppendOpen) scrollBottomPadding = appendBottomOffset + 80;
  const jumpTodayBottomOffset = FLOATING_DOCK_HEIGHT + Math.max(bottomInset, 10) + 18;
  return { appendBottomOffset, scrollBottomPadding, jumpTodayBottomOffset };
}

export function DailyJumpTodayPill({
  bottomOffset,
  hapticsEnabled,
  onJumpToday,
}: DailyJumpTodayPillProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;
  const sharpRadii = theme.radii.pill === 0;

  return (
    <Pressable
      testID="daily-jump-today-pill"
      accessibilityRole="button"
      accessibilityLabel={t("daily.jumpToToday")}
      hitSlop={6}
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        onJumpToday();
      }}
      style={({ pressed }) => [
        styles.jumpTodayPill,
        {
          left: theme.spacing.screenX,
          bottom: bottomOffset,
          backgroundColor: theme.isDark ? theme.colors.elevatedSurface : "#181A20",
          borderRadius: sharpRadii ? 0 : 999,
          borderColor: theme.colors.surfaceRim,
          opacity: pressed ? 0.84 : 1,
          transform: [{ scale: pressed ? pressScale : 1 }],
        },
      ]}
    >
      <ArrowLeftIcon size={14} color="#FFFFFF" />
      <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={styles.jumpTodayPillText}>
        {t("daily.jumpToToday")}
      </Text>
    </Pressable>
  );
}

function DailyAppendTopFade({ canvasColor }: { readonly canvasColor: string }): React.ReactElement {
  return (
    <View pointerEvents="none" style={styles.appendTopFade}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="inkade-daily-append-top-fade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0%" stopColor={canvasColor} stopOpacity="0" />
            <Stop offset="100%" stopColor={canvasColor} stopOpacity="1" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#inkade-daily-append-top-fade)" />
      </Svg>
    </View>
  );
}

function DailyAppendCaptureButton({
  hapticsEnabled,
}: {
  readonly hapticsEnabled: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;
  const sharpRadii = theme.radii.pill === 0;

  return (
    <Pressable
      testID="daily-open-full-capture-btn"
      accessibilityRole="button"
      accessibilityLabel={t("mobile.capture.title")}
      accessibilityHint={t("mobile.capture.quickHint")}
      hitSlop={4}
      onPress={() => {
        void triggerImpactHaptic(hapticsEnabled, "light");
        router.push("/capture?target=daily");
      }}
      style={({ pressed }) => [
        styles.captureBtn,
        { opacity: pressed ? 0.8 : 1, transform: [{ scale: pressed ? pressScale : 1 }] },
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
  );
}

export function DailyQuickAppendDock({
  draftText,
  isViewingToday,
  isPending,
  keyboardHeight,
  appendBottomOffset,
  hapticsEnabled,
  onChangeDraftText,
  onSubmit,
  onDismiss,
}: DailyQuickAppendDockProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [isAppendFocused, setIsAppendFocused] = useState(false);
  const sendBtnScale = useRef(new Animated.Value(0.86)).current;
  const inputRef = useRef<React.ComponentRef<typeof TextInput> | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const canSubmit = draftText.trim().length > 0 && !isPending;
  const sharpRadii = theme.radii.pill === 0;
  const pillBorderColor = isAppendFocused ? theme.colors.actionTint : theme.colors.surfaceRim;
  const sendIconColor = canSubmit ? theme.colors.actionTintOnSolid : theme.colors.mutedForeground;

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

  return (
    <View
      testID="daily-quick-append-dock"
      pointerEvents="box-none"
      style={[styles.appendOverlay, { bottom: appendBottomOffset }]}
    >
      <DailyAppendTopFade canvasColor={theme.colors.canvas} />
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
        <DailyAppendCaptureButton hapticsEnabled={hapticsEnabled} />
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
            ref={inputRef}
            value={draftText}
            onChangeText={onChangeDraftText}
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
            onSubmitEditing={onSubmit}
            style={[styles.appendInput, { color: theme.colors.foreground }]}
          />
          <Animated.View style={{ transform: [{ scale: sendBtnScale }] }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("mobile.common.save")}
              accessibilityState={{ disabled: !canSubmit }}
              disabled={!canSubmit}
              hitSlop={8}
              onPress={onSubmit}
              style={({ pressed }) => [
                styles.innerSendBtn,
                {
                  backgroundColor: canSubmit ? theme.colors.actionTint : "transparent",
                  borderRadius: sharpRadii ? 0 : 17,
                  opacity: pressed && canSubmit ? 0.85 : 1,
                },
              ]}
            >
              {isPending ? (
                <ActivityIndicator size="small" color={theme.colors.actionTintOnSolid} />
              ) : (
                <ArrowUpIcon size={18} color={sendIconColor} />
              )}
            </Pressable>
          </Animated.View>
          <Pressable
            testID="daily-quick-append-dismiss-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.common.close")}
            hitSlop={8}
            onPress={() => {
              Keyboard.dismiss();
              onDismiss();
            }}
            style={({ pressed }) => [styles.dismissBtn, { opacity: pressed ? 0.6 : 1 }]}
          >
            <CloseCircleIcon size={18} color={theme.colors.mutedForeground} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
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
  jumpTodayPillText: { color: "#FFFFFF", fontSize: 13, lineHeight: 17, fontWeight: "600" },
  appendOverlay: { position: "absolute", left: 0, right: 0, zIndex: 30 },
  appendTopFade: { width: "100%", height: 16 },
  appendBar: { flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 6 },
  captureBtn: {
    width: 44,
    height: 44,
    marginLeft: -4,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  captureWell: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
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
  appendInput: { flex: 1, fontSize: 15.5, lineHeight: 20, paddingVertical: 6 },
  innerSendBtn: { width: 34, height: 34, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  dismissBtn: { width: 28, height: 34, alignItems: "center", justifyContent: "center", flexShrink: 0 },
});
