import { PRIMARY_NAV_ITEM_IDS } from "@inkade/core";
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
import { InkadeScrollEdgeBlurView } from "../../modules/inkade-glass/index.ts";
import {
  NativeGlassGroup,
  NativeGlassSurface,
  ScrollEdgeMask,
} from "../components/native/index.ts";
import { triggerImpactHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../theme/tokens.ts";
import {
  animateDockSpringScale,
  CAPTURE_BUTTON_SIZE,
  FADE_ABOVE_DOCK_HEIGHT,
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
    case PRIMARY_NAV_ITEM_IDS.byKey.Daily:
      return focused ? (
        <CalendarMinimalisticBoldIcon size={TAB_ICON_SIZE} color={color} />
      ) : (
        <CalendarMinimalisticIcon size={TAB_ICON_SIZE} color={color} />
      );
    case PRIMARY_NAV_ITEM_IDS.byKey.Inbox:
      return focused ? (
        <InboxBoldIcon size={TAB_ICON_SIZE} color={color} />
      ) : (
        <InboxIcon size={TAB_ICON_SIZE} color={color} />
      );
    case PRIMARY_NAV_ITEM_IDS.byKey.Library:
      return focused ? (
        <BookBookmarkBoldIcon size={TAB_ICON_SIZE} color={color} />
      ) : (
        <BookBookmarkIcon size={TAB_ICON_SIZE} color={color} />
      );
    case PRIMARY_NAV_ITEM_IDS.byKey.Tasks:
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

  const innerRadius = (FLOATING_DOCK_HEIGHT - 8) / 2;
  const contentColor = focused ? theme.colors.actionTint : theme.colors.mutedForeground;
  const activePillBg = focused ? theme.colors.activeTabPillBg : "transparent";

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
                {
                  backgroundColor: theme.colors.actionTint,
                  borderColor: theme.colors.canvas,
                  borderRadius: theme.radii.pill,
                },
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
  const captureRadius = CAPTURE_BUTTON_SIZE / 2;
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
  const edgeColor =
    activeTab === PRIMARY_NAV_ITEM_IDS.byKey.Library ? theme.colors.groupedCanvas : theme.colors.canvas;
  const solidBackdropHeight = dockBottomOffset + Math.round(FLOATING_DOCK_HEIGHT * 0.58);
  const fadeHeight = solidBackdropHeight + FADE_ABOVE_DOCK_HEIGHT;
  const capsuleRadius = FLOATING_DOCK_HEIGHT / 2;
  const tabs: readonly TabItemSpec[] = [
    { key: PRIMARY_NAV_ITEM_IDS.byKey.Daily, label: t("mobile.tabs.daily") },
    { key: PRIMARY_NAV_ITEM_IDS.byKey.Tasks, label: t("mobile.tabs.tasks") },
    { key: PRIMARY_NAV_ITEM_IDS.byKey.Inbox, label: t("mobile.tabs.inbox"), badge: inboxBadge },
    { key: PRIMARY_NAV_ITEM_IDS.byKey.Library, label: t("mobile.tabs.library") },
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
        <ScrollEdgeMask
          testID="floating-dock-scroll-edge-mask"
          edge="bottom"
          height={FADE_ABOVE_DOCK_HEIGHT}
          color={edgeColor}
          maxOpacity={1}
        />
        <View
          testID="floating-dock-opaque-backdrop"
          style={[styles.bottomSolidBackdrop, { height: solidBackdropHeight, backgroundColor: edgeColor }]}
        />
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
  bottomFadeWrap: { position: "absolute", left: 0, right: 0, bottom: 0, justifyContent: "flex-end" },
  bottomSolidBackdrop: { width: "100%" },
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
