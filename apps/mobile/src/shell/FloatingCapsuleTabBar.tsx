import { useInkadeTranslation } from "@inkade/i18n";
import { BookBookmarkIcon as BookBookmarkBoldIcon } from "@solar-icons/react-native/bold/book-bookmark";
import { CalendarMinimalisticIcon as CalendarMinimalisticBoldIcon } from "@solar-icons/react-native/bold/calendar-minimalistic";
import { ChatRoundDotsIcon as ChatRoundDotsBoldIcon } from "@solar-icons/react-native/bold/chat-round-dots";
import { InboxIcon as InboxBoldIcon } from "@solar-icons/react-native/bold/inbox";
import { AddIcon } from "@solar-icons/react-native/linear/add";
import { BookBookmarkIcon } from "@solar-icons/react-native/linear/book-bookmark";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { ChatRoundDotsIcon } from "@solar-icons/react-native/linear/chat-round-dots";
import { InboxIcon } from "@solar-icons/react-native/linear/inbox";
import React, { useEffect, useRef, useState } from "react";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import { NativeGlassGroup, NativeGlassSurface } from "../components/native/index.ts";
import { triggerImpactHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../theme/tokens.ts";
import {
  computeFloatingDockBottomOffset,
  computeFloatingDockClearance,
  FLOATING_DOCK_HEIGHT,
  resolveActiveMobileTab,
  type MobileTabKey,
} from "./tab-fab-visibility.ts";

export {
  computeFloatingDockBottomOffset,
  computeFloatingDockClearance,
  FLOATING_DOCK_HEIGHT,
  resolveActiveMobileTab,
  type MobileTabKey,
};

export interface FloatingCapsuleTabBarProps {
  readonly activeTab: MobileTabKey;
  readonly visible: boolean;
  readonly showCaptureButton: boolean;
  readonly inboxBadge?: string | number | undefined;
  readonly threadsBadge?: string | number | undefined;
  readonly onSelectTab: (tab: MobileTabKey) => void;
  readonly onPressCapture: () => void;
  readonly onLongPressCapture?: (() => void) | undefined;
}

const TAB_ICON_SIZE = 22;
const CAPTURE_BUTTON_SIZE = 56;
const FADE_ABOVE_DOCK_HEIGHT = 36;

interface TabItemSpec {
  readonly key: MobileTabKey;
  readonly label: string;
  readonly badge?: string | number | undefined;
}

function resolveActiveTabPillBg(isDark: boolean): string {
  return isDark ? "rgba(255, 255, 255, 0.12)" : "rgba(15, 23, 42, 0.07)";
}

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
    case "threads":
      return focused ? (
        <ChatRoundDotsBoldIcon size={TAB_ICON_SIZE} color={color} />
      ) : (
        <ChatRoundDotsIcon size={TAB_ICON_SIZE} color={color} />
      );
  }
}

interface FloatingDockTabButtonProps {
  readonly tab: TabItemSpec;
  readonly focused: boolean;
  readonly theme: MobileTheme;
  readonly hapticsEnabled: boolean;
  readonly onSelect: (tab: MobileTabKey) => void;
}

function FloatingDockTabButton({
  tab,
  focused,
  theme,
  hapticsEnabled,
  onSelect,
}: FloatingDockTabButtonProps): React.ReactElement {
  const tapScale = useRef(new Animated.Value(1)).current;

  const animateTapScale = (toValue: number) => {
    if (theme.effectiveReducedMotion) {
      tapScale.setValue(1);
      return;
    }
    Animated.spring(tapScale, {
      toValue,
      damping: 14,
      stiffness: 380,
      mass: 0.6,
      useNativeDriver: true,
    }).start();
  };

  const innerRadius = theme.radii.pill === 0 ? 0 : 25;
  const contentColor = focused ? theme.colors.actionTint : theme.colors.mutedForeground;
  const activePillBg = focused ? resolveActiveTabPillBg(theme.isDark) : "transparent";
  const badgeRingColor = theme.colors.canvas;

  const handlePress = () => {
    void triggerSelectionHaptic(hapticsEnabled);
    if (!theme.effectiveReducedMotion) {
      tapScale.setValue(0.88);
      animateTapScale(1);
    }
    onSelect(tab.key);
  };

  return (
    <Pressable
      testID={`tab-btn-${tab.key}`}
      accessibilityRole="tab"
      accessibilityLabel={tab.label}
      accessibilityState={{ selected: focused }}
      onPressIn={() => animateTapScale(0.88)}
      onPressOut={() => animateTapScale(1)}
      onPress={handlePress}
      style={[
        styles.tabItem,
        {
          borderRadius: innerRadius,
          backgroundColor: activePillBg,
        },
      ]}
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
                  borderColor: badgeRingColor,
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
          style={[
            styles.tabLabel,
            {
              color: contentColor,
              fontWeight: focused ? "600" : "500",
            },
          ]}
        >
          {tab.label}
        </Text>
      </Animated.View>
    </Pressable>
  );
}

/**
 * 2026 Split Floating Capsule Dock backed by `<NativeGlassSurface>` (iOS 26 `UIGlassEffect`,
 * iOS < 26 `BlurView`, Android 15 `BlurView` + `BlurTargetView` GPU `RenderEffect`).
 * Renders the 4-tab main glass capsule on the left and, when eligible, a standalone circular
 * glass Capture (`+`) button on the right, over a soft bottom canvas dissolve gradient.
 */
export function FloatingCapsuleTabBar({
  activeTab,
  visible,
  showCaptureButton,
  inboxBadge,
  threadsBadge,
  onSelectTab,
  onPressCapture,
  onLongPressCapture,
}: FloatingCapsuleTabBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const [rendered, setRendered] = useState(visible);
  const visibilityOpacity = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const visibilityOffset = useRef(new Animated.Value(visible ? 0 : 18)).current;
  const captureScale = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (visible) {
      setRendered(true);
      if (theme.effectiveReducedMotion) {
        visibilityOpacity.setValue(1);
        visibilityOffset.setValue(0);
        return;
      }
      Animated.parallel([
        Animated.timing(visibilityOpacity, {
          toValue: 1,
          duration: theme.motion.quick,
          useNativeDriver: true,
        }),
        Animated.spring(visibilityOffset, {
          toValue: 0,
          damping: 20,
          stiffness: 340,
          mass: 0.7,
          useNativeDriver: true,
        }),
      ]).start();
      return;
    }

    if (theme.effectiveReducedMotion) {
      visibilityOpacity.setValue(0);
      visibilityOffset.setValue(18);
      setRendered(false);
      return;
    }

    Animated.parallel([
      Animated.timing(visibilityOpacity, {
        toValue: 0,
        duration: 130,
        useNativeDriver: true,
      }),
      Animated.timing(visibilityOffset, {
        toValue: 18,
        duration: 130,
        useNativeDriver: true,
      }),
    ]).start(({ finished }) => {
      if (finished) {
        setRendered(false);
      }
    });
  }, [theme.effectiveReducedMotion, theme.motion.quick, visibilityOffset, visibilityOpacity, visible]);

  if (!rendered) {
    return null;
  }

  const animateCaptureScale = (toValue: number) => {
    if (theme.effectiveReducedMotion) {
      captureScale.setValue(1);
      return;
    }
    Animated.spring(captureScale, {
      toValue,
      damping: 15,
      stiffness: 360,
      mass: 0.65,
      useNativeDriver: true,
    }).start();
  };

  const dockBottomOffset = computeFloatingDockBottomOffset(insets.bottom);
  const fadeHeight = dockBottomOffset + FLOATING_DOCK_HEIGHT + FADE_ABOVE_DOCK_HEIGHT;
  const capsuleRadius = theme.radii.pill === 0 ? 0 : 29;
  const captureRadius = theme.radii.pill === 0 ? 0 : CAPTURE_BUTTON_SIZE / 2;
  const reserveLibraryCaptureSlot = activeTab === "library" && !showCaptureButton;
  const hasCaptureSlot = showCaptureButton || reserveLibraryCaptureSlot;

  const tabs: readonly TabItemSpec[] = [
    { key: "daily", label: t("mobile.tabs.daily") },
    { key: "inbox", label: t("mobile.tabs.inbox"), badge: inboxBadge },
    { key: "library", label: t("mobile.tabs.library") },
    { key: "threads", label: t("mobile.tabs.threads"), badge: threadsBadge },
  ];

  const handleCapturePress = () => {
    void triggerImpactHaptic(hapticsEnabled, "light");
    onPressCapture();
  };

  const handleCaptureLongPress = () => {
    if (!onLongPressCapture) return;
    void triggerImpactHaptic(hapticsEnabled, "medium");
    onLongPressCapture();
  };

  let trailingCaptureSlot: React.ReactNode = null;
  if (showCaptureButton) {
    trailingCaptureSlot = (
      <Animated.View style={{ transform: [{ scale: captureScale }] }}>
        <NativeGlassSurface
          borderRadius={captureRadius}
          interactive
          strong
          style={styles.captureSurface}
        >
          <Pressable
            testID="tabs-capture-fab"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.capture.title")}
            accessibilityHint={t("mobile.capture.quickHint")}
            delayLongPress={380}
            onPressIn={() => animateCaptureScale(0.92)}
            onPressOut={() => animateCaptureScale(1)}
            onPress={handleCapturePress}
            onLongPress={onLongPressCapture ? handleCaptureLongPress : undefined}
            style={[styles.capturePressable, { borderRadius: captureRadius }]}
          >
            <AddIcon size={24} color={theme.colors.foreground} />
          </Pressable>
        </NativeGlassSurface>
      </Animated.View>
    );
  } else if (reserveLibraryCaptureSlot) {
    trailingCaptureSlot = (
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={styles.capturePlaceholder}
      />
    );
  }

  return (
    <Animated.View
      pointerEvents={visible ? "box-none" : "none"}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
      style={[
        styles.overlayRoot,
        {
          opacity: visibilityOpacity,
          transform: [{ translateY: visibilityOffset }],
        },
      ]}
    >
      <View pointerEvents="none" style={[styles.bottomFadeWrap, { height: fadeHeight }]}>
        <Svg width="100%" height="100%">
          <Defs>
            <LinearGradient id="inkade-floating-dock-fade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor={theme.colors.canvas} stopOpacity="0" />
              <Stop offset="35%" stopColor={theme.colors.canvas} stopOpacity="0.62" />
              <Stop offset="68%" stopColor={theme.colors.canvas} stopOpacity="0.96" />
              <Stop offset="100%" stopColor={theme.colors.canvas} stopOpacity="1" />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#inkade-floating-dock-fade)" />
        </Svg>
      </View>

      <View
        pointerEvents="box-none"
        style={[
          styles.dockOuter,
          {
            paddingBottom: dockBottomOffset,
            paddingHorizontal: hasCaptureSlot ? 14 : 16,
          },
        ]}
      >
        <NativeGlassGroup spacing={10} style={styles.dockGroup}>
          <NativeGlassSurface
            borderRadius={capsuleRadius}
            interactive
            style={styles.mainCapsule}
          >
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

          {trailingCaptureSlot}
        </NativeGlassGroup>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlayRoot: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 50,
  },
  bottomFadeWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
  },
  dockOuter: {
    width: "100%",
    maxWidth: 480,
    alignSelf: "center",
  },
  dockGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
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
  tabItemInner: {
    alignItems: "center",
    justifyContent: "center",
    gap: 1,
  },
  iconSlot: {
    width: 42,
    height: 26,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  badge: {
    position: "absolute",
    top: -4,
    right: 0,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: 10,
    lineHeight: 12,
    fontWeight: "700",
    textAlign: "center",
  },
  tabLabel: {
    fontSize: 11,
    lineHeight: 14,
    textAlign: "center",
  },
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
  capturePlaceholder: {
    width: CAPTURE_BUTTON_SIZE,
    height: CAPTURE_BUTTON_SIZE,
    flexShrink: 0,
  },
});
