import { useInkadeTranslation } from "@inkade/i18n";
import { BookBookmarkIcon as BookBookmarkBoldIcon } from "@solar-icons/react-native/bold/book-bookmark";
import { CalendarMinimalisticIcon as CalendarMinimalisticBoldIcon } from "@solar-icons/react-native/bold/calendar-minimalistic";
import { InboxIcon as InboxBoldIcon } from "@solar-icons/react-native/bold/inbox";
import { AddIcon } from "@solar-icons/react-native/linear/add";
import { BookBookmarkIcon } from "@solar-icons/react-native/linear/book-bookmark";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { ChecklistMinimalisticIcon as ChecklistMinimalisticBoldIcon } from "@solar-icons/react-native/bold/checklist-minimalistic";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { InboxIcon } from "@solar-icons/react-native/linear/inbox";
import React, { useRef } from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import { InkadeScrollEdgeBlurView } from "../../modules/inkade-glass/index.ts";
import { NativeGlassGroup, NativeGlassSurface } from "../components/native/index.ts";
import { triggerImpactHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../theme/tokens.ts";
import {
  animateDockSpringScale,
  CAPTURE_BUTTON_SIZE,
  FADE_ABOVE_DOCK_HEIGHT,
  resolveActiveTabPillBg,
  TAB_ICON_SIZE,
  useFloatingDockVisibility,
  type FloatingCapsuleTabBarProps,
  type TabItemSpec,
} from "./floating-tab-bar-motion.ts";
import {
  computeFloatingDockBottomOffset,
  FLOATING_DOCK_HEIGHT,
  resolveActiveMobileTab,
  type MobileTabKey,
} from "./tab-fab-visibility.ts";

export {
  resolveActiveMobileTab,
  type FloatingCapsuleTabBarProps,
  type MobileTabKey,
};

function renderTabGlyph(tab: MobileTabKey, focused: boolean, color: string): React.ReactElement {
  switch (tab) {
    case "daily":
      return focused ? (
        <CalendarMinimalisticBoldIcon size={TAB_ICON_SIZE} color={color} />
      ) : (
        <CalendarMinimalisticIcon size={TAB_ICON_SIZE} color={color} />
      );
    case "inbox":
      return focused ? (
        <InboxBoldIcon size={TAB_ICON_SIZE} color={color} />
      ) : (
        <InboxIcon size={TAB_ICON_SIZE} color={color} />
      );
    case "library":
      return focused ? (
        <BookBookmarkBoldIcon size={TAB_ICON_SIZE} color={color} />
      ) : (
        <BookBookmarkIcon size={TAB_ICON_SIZE} color={color} />
      );
    case "tasks":
      return focused ? (
        <ChecklistMinimalisticBoldIcon size={TAB_ICON_SIZE} color={color} />
      ) : (
        <ChecklistMinimalisticIcon size={TAB_ICON_SIZE} color={color} />
      );
  }
}

function FloatingDockTabButton({
  tab,
  focused,
  theme,
  hapticsEnabled,
  onSelect,
}: {
  readonly tab: TabItemSpec;
  readonly focused: boolean;
  readonly theme: MobileTheme;
  readonly hapticsEnabled: boolean;
  readonly onSelect: (tab: MobileTabKey) => void;
}): React.ReactElement {
  const tapScale = useRef(new Animated.Value(1)).current;
  const animateTap = (toValue: number) =>
    animateDockSpringScale(tapScale, toValue, theme.effectiveReducedMotion, {
      damping: 14,
      stiffness: 380,
      mass: 0.6,
    });

  const innerRadius = theme.radii.pill === 0 ? 0 : 25;
  const contentColor = focused ? theme.colors.actionTint : theme.colors.mutedForeground;
  const activePillBg = focused ? resolveActiveTabPillBg(theme.isDark) : "transparent";

  return (
    <Pressable
      testID={`tab-btn-${tab.key}`}
      accessibilityRole="tab"
      accessibilityLabel={tab.label}
      accessibilityState={{ selected: focused }}
      onPressIn={() => animateTap(0.88)}
      onPressOut={() => animateTap(1)}
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        if (!theme.effectiveReducedMotion) {
          tapScale.setValue(0.88);
          animateTap(1);
        }
        onSelect(tab.key);
      }}
      style={[styles.tabItem, { borderRadius: innerRadius, backgroundColor: activePillBg }]}
    >
      <Animated.View style={[styles.tabItemInner, { transform: [{ scale: tapScale }] }]}>
        <View style={styles.iconSlot}>
          {renderTabGlyph(tab.key, focused, contentColor)}
          {tab.badge !== undefined && String(tab.badge).length > 0 ? (
            <View
              style={[
                styles.badge,
                { backgroundColor: theme.colors.actionTint, borderColor: theme.colors.canvas },
              ]}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.1}
                style={[
                  styles.badgeText,
                  theme.typography.tabularNums,
                  { color: theme.colors.actionTintOnSolid },
                ]}
              >
                {String(tab.badge)}
              </Text>
            </View>
          ) : null}
        </View>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.15}
          style={[styles.tabLabel, { color: contentColor, fontWeight: focused ? "600" : "500" }]}
        >
          {tab.label}
        </Text>
      </Animated.View>
    </Pressable>
  );
}

function FloatingDockCaptureButton({
  theme,
  hapticsEnabled,
  titleLabel,
  hintLabel,
  onPressCapture,
  onLongPressCapture,
}: {
  readonly theme: MobileTheme;
  readonly hapticsEnabled: boolean;
  readonly titleLabel: string;
  readonly hintLabel: string;
  readonly onPressCapture: () => void;
  readonly onLongPressCapture?: (() => void) | undefined;
}): React.ReactElement {
  const captureScale = useRef(new Animated.Value(1)).current;
  const captureRadius = theme.radii.pill === 0 ? 0 : CAPTURE_BUTTON_SIZE / 2;
  const animateCapture = (toValue: number) =>
    animateDockSpringScale(captureScale, toValue, theme.effectiveReducedMotion, {
      damping: 15,
      stiffness: 360,
      mass: 0.65,
    });

  return (
    <Animated.View style={{ transform: [{ scale: captureScale }] }}>
      <NativeGlassSurface borderRadius={captureRadius} interactive strong style={styles.captureSurface}>
        <Pressable
          testID="tabs-capture-fab"
          accessibilityRole="button"
          accessibilityLabel={titleLabel}
          accessibilityHint={hintLabel}
          onPressIn={() => animateCapture(0.92)}
          onPressOut={() => animateCapture(1)}
          onPress={() => {
            void triggerImpactHaptic(hapticsEnabled, "light");
            onPressCapture();
          }}
          onLongPress={
            onLongPressCapture
              ? () => {
                  void triggerImpactHaptic(hapticsEnabled, "medium");
                  onLongPressCapture();
                }
              : undefined
          }
          delayLongPress={360}
          style={[styles.capturePressable, { borderRadius: captureRadius }]}
        >
          <AddIcon size={24} color={theme.colors.foreground} />
        </Pressable>
      </NativeGlassSurface>
    </Animated.View>
  );
}

/**
 * 2026 Split Floating Capsule Dock backed by `<NativeGlassSurface>` (iOS 26 `UIGlassEffect`,
 * iOS < 26 full-intensity `BlurView`, Android 12+ local `InkadeAndroidGlassView` GPU
 * `RenderEffect`, with a whisper-light bottom safe-area veil + iOS progressive scroll-edge blur).
 * Renders the 4-tab main glass capsule on the left and, when eligible, a standalone circular
 * glass Capture (`+`) button on the right, over a soft bottom canvas dissolve gradient.
 */
export function FloatingCapsuleTabBar({
  activeTab,
  visible,
  showCaptureButton,
  inboxBadge,
  onSelectTab,
  onPressCapture,
  onLongPressCapture,
}: FloatingCapsuleTabBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const { rendered, visibilityOpacity, visibilityOffset } = useFloatingDockVisibility({
    visible,
    reducedMotion: theme.effectiveReducedMotion,
    quickDurationMs: theme.motion.quick,
  });

  if (!rendered) return null;

  const dockBottomOffset = computeFloatingDockBottomOffset(insets.bottom);
  const fadeHeight = dockBottomOffset + FADE_ABOVE_DOCK_HEIGHT;
  const capsuleRadius = theme.radii.pill === 0 ? 0 : 29;
  const tabs: readonly TabItemSpec[] = [
    { key: "daily", label: t("mobile.tabs.daily") },
    { key: "tasks", label: t("mobile.tabs.tasks") },
    { key: "inbox", label: t("mobile.tabs.inbox"), badge: inboxBadge },
    { key: "library", label: t("mobile.tabs.library") },
  ];

  return (
    <Animated.View
      pointerEvents={visible ? "box-none" : "none"}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
      style={[
        styles.overlayRoot,
        { opacity: visibilityOpacity, transform: [{ translateY: visibilityOffset }] },
      ]}
    >
      <View pointerEvents="none" style={[styles.bottomFadeWrap, { height: fadeHeight }]}>
        {Platform.OS === "ios" && InkadeScrollEdgeBlurView ? (
          <InkadeScrollEdgeBlurView
            edge="bottom"
            isDark={theme.isDark}
            falloff={0.55}
            enabled
            pointerEvents="none"
            style={StyleSheet.absoluteFill}
          />
        ) : null}
        <Svg width="100%" height="100%">
          <Defs>
            <LinearGradient id="inkade-floating-dock-fade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor={theme.colors.canvas} stopOpacity="0" />
              <Stop
                offset="55%"
                stopColor={theme.colors.canvas}
                stopOpacity={theme.isDark ? "0.08" : "0.06"}
              />
              <Stop
                offset="85%"
                stopColor={theme.colors.canvas}
                stopOpacity={theme.isDark ? "0.18" : "0.14"}
              />
              <Stop
                offset="100%"
                stopColor={theme.colors.canvas}
                stopOpacity={theme.isDark ? "0.28" : "0.22"}
              />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#inkade-floating-dock-fade)" />
        </Svg>
      </View>

      <View
        pointerEvents="box-none"
        style={[
          styles.dockOuter,
          { paddingBottom: dockBottomOffset, paddingHorizontal: showCaptureButton ? 14 : 16 },
        ]}
      >
        <NativeGlassGroup spacing={10} style={styles.dockGroup}>
          <NativeGlassSurface borderRadius={capsuleRadius} interactive style={styles.mainCapsule}>
            {tabs.map((tab) => (
              <FloatingDockTabButton
                key={tab.key}
                tab={tab}
                focused={activeTab === tab.key}
                theme={theme}
                hapticsEnabled={hapticsEnabled}
                onSelect={onSelectTab}
              />
            ))}
          </NativeGlassSurface>

          {showCaptureButton ? (
            <FloatingDockCaptureButton
              theme={theme}
              hapticsEnabled={hapticsEnabled}
              titleLabel={t("mobile.capture.title")}
              hintLabel={t("mobile.capture.quickHint")}
              onPressCapture={onPressCapture}
              onLongPressCapture={onLongPressCapture}
            />
          ) : null}
        </NativeGlassGroup>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlayRoot: { position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 50 },
  bottomFadeWrap: { position: "absolute", left: 0, right: 0, bottom: 0 },
  dockOuter: { width: "100%", maxWidth: 480, alignSelf: "center" },
  dockGroup: { flexDirection: "row", alignItems: "center", gap: 10 },
  mainCapsule: {
    flex: 1,
    height: FLOATING_DOCK_HEIGHT,
    padding: 4,
    flexDirection: "row",
    alignItems: "center",
  },
  tabItem: {
    flex: 1,
    height: FLOATING_DOCK_HEIGHT - 8,
    alignItems: "center",
    justifyContent: "center",
  },
  tabItemInner: { alignItems: "center", justifyContent: "center", gap: 1 },
  iconSlot: {
    width: 56,
    height: 26,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  badge: {
    position: "absolute",
    top: -5,
    right: 0,
    minWidth: 15,
    height: 15,
    borderRadius: 7.5,
    paddingHorizontal: 3.5,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { fontSize: 9.5, lineHeight: 11.5, fontWeight: "700", textAlign: "center" },
  tabLabel: { fontSize: 11, lineHeight: 14, textAlign: "center" },
  captureSurface: {
    width: CAPTURE_BUTTON_SIZE,
    height: CAPTURE_BUTTON_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  capturePressable: {
    width: CAPTURE_BUTTON_SIZE,
    height: CAPTURE_BUTTON_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
});
