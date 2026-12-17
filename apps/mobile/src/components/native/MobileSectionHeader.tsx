import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import React from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { MobileBadge } from "./MobileBadge.tsx";
import {
  resolveCompactHitSlop,
  resolveMobilePressScale,
  resolveMobileTouchTarget,
} from "./native-primitive-helpers.ts";

const SECTION_ACTION_HEIGHT = 28;

export interface MobileSectionHeaderProps {
  readonly title: string;
  readonly count?: number | undefined;
  readonly icon?: React.ReactNode | undefined;
  readonly tone?: "default" | "eyebrow" | undefined;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void) | undefined;
  readonly actionTestID?: string | undefined;
  readonly collapsible?: boolean | undefined;
  readonly collapsed?: boolean | undefined;
  readonly toggleAccessibilityLabel?: string | undefined;
  readonly onToggleCollapse?: (() => void) | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
}

function renderCollapseGlyph(
  collapsible: boolean,
  collapsed: boolean,
  color: string,
): React.ReactNode {
  if (!collapsible) return null;
  if (collapsed) return <AltArrowRightIcon size={15} color={color} />;
  return <AltArrowDownIcon size={15} color={color} />;
}

function renderTitleText(
  title: string,
  tone: "default" | "eyebrow",
  color: string,
): React.ReactElement {
  return (
    <Text
      numberOfLines={1}
      maxFontSizeMultiplier={1.25}
      style={[
        tone === "eyebrow" ? styles.eyebrowTitle : styles.defaultTitle,
        { color },
      ]}
    >
      {title}
    </Text>
  );
}

/**
 * Shared section header with optional icon well, item count pill, collapse toggle,
 * and trailing inline action button.
 */
export function MobileSectionHeader({
  title,
  count,
  icon,
  tone = "default",
  actionLabel,
  onAction,
  actionTestID,
  collapsible = false,
  collapsed = false,
  toggleAccessibilityLabel,
  onToggleCollapse,
  style,
  testID,
}: MobileSectionHeaderProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const titleColor = tone === "eyebrow" ? theme.colors.mutedForeground : theme.colors.foreground;
  const minTouch = resolveMobileTouchTarget(theme);
  const actionHitSlop = resolveCompactHitSlop(SECTION_ACTION_HEIGHT, minTouch, 8);
  const toggleVisualHeight = tone === "eyebrow" ? 17 : 20;
  const toggleHitSlop = resolveCompactHitSlop(toggleVisualHeight, minTouch, 6);

  const leftContent = (
    <View style={styles.leftGroup}>
      {icon ? (
        <View
          testID={testID ? `${testID}-icon-well` : undefined}
          style={styles.iconWell}
        >
          {icon}
        </View>
      ) : null}
      {renderCollapseGlyph(collapsible, collapsed, theme.colors.statusIconForeground)}
      {renderTitleText(title, tone, titleColor)}
      {typeof count === "number" ? <MobileBadge label={String(count)} size="sm" /> : null}
    </View>
  );

  return (
    <View testID={testID} style={[styles.row, style]}>
      {collapsible && onToggleCollapse ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={toggleAccessibilityLabel ?? title}
          accessibilityState={{ expanded: !collapsed }}
          hitSlop={toggleHitSlop}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onToggleCollapse();
          }}
          style={({ pressed }) => [
            styles.toggleWrap,
            pressed
              ? { opacity: 0.78, transform: [{ scale: resolveMobilePressScale(theme, true) }] }
              : undefined,
          ]}
        >
          {leftContent}
        </Pressable>
      ) : (
        <View style={styles.toggleWrap}>{leftContent}</View>
      )}

      {actionLabel && onAction ? (
        <Pressable
          testID={actionTestID}
          accessibilityRole="button"
          accessibilityLabel={actionLabel}
          hitSlop={actionHitSlop}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onAction();
          }}
          style={({ pressed }) => [
            styles.actionBtn,
            {
              transform: [{ scale: resolveMobilePressScale(theme, pressed) }],
            },
            pressed ? { opacity: 0.72 } : undefined,
          ]}
        >
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={[styles.actionLabel, { color: theme.colors.actionTint }]}
          >
            {actionLabel}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  toggleWrap: {
    flex: 1,
    minWidth: 0,
  },
  leftGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
  },
  iconWell: {
    minWidth: 20,
    minHeight: 20,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  defaultTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
    letterSpacing: -0.1,
    flexShrink: 1,
  },
  eyebrowTitle: {
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: "600",
    letterSpacing: 0.4,
    textTransform: "uppercase",
    flexShrink: 1,
  },
  actionBtn: {
    minHeight: SECTION_ACTION_HEIGHT,
    paddingHorizontal: 6,
    paddingVertical: 2,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  actionLabel: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },
});
