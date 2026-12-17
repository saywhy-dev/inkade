import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  resolveMobilePressScale,
  resolveRowReadingProgressTrackInsets,
  resolveRowUnreadDotLayout,
  resolveSwipeCircleColors,
  resolveSwipeTileMetrics,
  type RowReadingProgressBarSpec,
} from "./native-primitive-helpers.ts";
import type { MobileSwipeAction, SwipeableCloseHandle } from "./swipeable-adapter.ts";

export type MobileRowMetaTone = "default" | "accent" | "success" | "warning" | "destructive";

export interface MobileRowMetaItem {
  readonly key: string;
  readonly label: string;
  readonly icon?: React.ReactNode | undefined;
  readonly tone?: MobileRowMetaTone | undefined;
}

export interface MobileRowMicroIndicator {
  readonly key: string;
  readonly icon: React.ReactNode;
  readonly accessibilityLabel?: string | undefined;
}

function resolveMetaColor(theme: MobileTheme, tone: MobileRowMetaTone | undefined): string {
  switch (tone) {
    case "accent":
      return theme.colors.actionTint;
    case "success":
      return theme.colors.success;
    case "warning":
      return theme.colors.warning;
    case "destructive":
      return theme.colors.destructive;
    default:
      return theme.colors.mutedForeground;
  }
}

function renderSwipeIcon(
  icon: React.ReactNode | undefined,
  color: string,
  iconSize: number,
  fallbackLabel: string,
): React.ReactNode {
  if (React.isValidElement<{ readonly color?: string; readonly size?: number }>(icon)) {
    return React.cloneElement(icon, { color, size: icon.props.size ?? iconSize });
  }
  if (icon !== undefined && icon !== null) return icon;
  return (
    <Text numberOfLines={1} maxFontSizeMultiplier={1.15} style={[styles.swipeFallbackGlyph, { color }]}>
      {fallbackLabel.slice(0, 1)}
    </Text>
  );
}

export function renderMobileRowSwipeActions(
  actions: readonly MobileSwipeAction[],
  theme: MobileTheme,
  hapticsEnabled: boolean,
  closeHandle: SwipeableCloseHandle,
): React.ReactElement {
  const metrics = resolveSwipeTileMetrics(theme);
  return (
    <View
      style={[
        styles.swipeTray,
        {
          backgroundColor: theme.colors.canvas,
          paddingHorizontal: metrics.trayPaddingHorizontal,
          paddingVertical: metrics.trayPaddingVertical,
          gap: metrics.trayGap,
        },
      ]}
    >
      {actions.map((action) => {
        const colors = resolveSwipeCircleColors(theme, action.tone);
        return (
          <Pressable
            key={action.key}
            testID={action.testID}
            accessibilityRole="button"
            accessibilityLabel={action.label}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              closeHandle.close();
              action.onPress();
            }}
            style={[styles.swipeActionSlot, { width: metrics.slotSize, minHeight: metrics.slotSize }]}
          >
            {({ pressed }) => (
              <View
                style={[
                  styles.swipeActionCircle,
                  {
                    width: metrics.circleSize,
                    height: metrics.circleSize,
                    borderRadius: metrics.borderRadius,
                    backgroundColor: colors.bg,
                    opacity: pressed ? 0.78 : 1,
                    transform: [{ scale: resolveMobilePressScale(theme, pressed) }],
                  },
                ]}
              >
                {renderSwipeIcon(action.icon, colors.fg, metrics.iconSize, action.label)}
              </View>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

export function MobileRowMetaBar({
  meta,
  microIndicators,
  theme,
  testID,
}: {
  readonly meta: readonly MobileRowMetaItem[];
  readonly microIndicators: readonly MobileRowMicroIndicator[];
  readonly theme: MobileTheme;
  readonly testID?: string | undefined;
}): React.ReactElement | null {
  if (meta.length === 0 && microIndicators.length === 0) return null;

  return (
    <View style={styles.metaRow}>
      <View style={styles.metaItemsGroup}>
        {meta.map((item) => (
          <View key={item.key} style={styles.metaItem}>
            {item.icon}
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
              style={[
                theme.typography.tabularNums,
                {
                  fontSize: theme.typography.caption.fontSize,
                  lineHeight: theme.typography.caption.lineHeight,
                  fontWeight: theme.typography.caption.fontWeight,
                  color: resolveMetaColor(theme, item.tone),
                },
              ]}
            >
              {item.label}
            </Text>
          </View>
        ))}
      </View>

      {microIndicators.length > 0 ? (
        <View testID={testID ? `${testID}-micro-indicators` : undefined} style={styles.microIndicatorsRow}>
          {microIndicators.map((indicator) => (
            <View
              key={indicator.key}
              accessibilityLabel={indicator.accessibilityLabel}
              style={styles.microIndicatorItem}
            >
              {indicator.icon}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function MobileRowDecorations({
  unreadDot,
  renderDivider,
  progressBar,
  horizontalInset,
  dividerLeft,
  dividerRight,
  theme,
  testID,
}: {
  readonly unreadDot: boolean;
  readonly renderDivider: boolean;
  readonly progressBar: RowReadingProgressBarSpec | null;
  readonly horizontalInset?: number | undefined;
  readonly dividerLeft?: number | undefined;
  readonly dividerRight?: number | undefined;
  readonly theme: MobileTheme;
  readonly testID?: string | undefined;
}): React.ReactElement {
  const unreadDotLayout = resolveRowUnreadDotLayout();
  const progressTrackInsets = resolveRowReadingProgressTrackInsets(
    horizontalInset ?? theme.spacing.screenX,
  );
  const resolvedDividerLeft = dividerLeft ?? theme.spacing.screenX;
  const resolvedDividerRight = dividerRight ?? theme.spacing.screenX;

  return (
    <>
      {unreadDot ? (
        <View
          pointerEvents="none"
          testID={testID ? `${testID}-unread-dot` : undefined}
          style={[
            styles.unreadDot,
            {
              left: unreadDotLayout.left,
              top: unreadDotLayout.top,
              width: unreadDotLayout.size,
              height: unreadDotLayout.size,
              borderRadius: unreadDotLayout.borderRadius,
              backgroundColor: theme.colors.actionTint,
            },
          ]}
        />
      ) : null}

      {renderDivider ? (
        <View
          testID={testID ? `${testID}-divider` : undefined}
          style={[
            styles.divider,
            {
              left: resolvedDividerLeft,
              right: resolvedDividerRight,
              backgroundColor: theme.colors.hairline,
              opacity: theme.isDark ? 0.85 : 0.72,
            },
          ]}
        />
      ) : null}

      {progressBar ? (
        <View
          pointerEvents="none"
          testID={testID ? `${testID}-reading-progress` : undefined}
          style={[
            styles.readingProgressTrack,
            {
              left: progressTrackInsets.left,
              right: progressTrackInsets.right,
              bottom: progressTrackInsets.bottom,
              height: progressBar.height,
              borderRadius: progressBar.borderRadius,
              backgroundColor: theme.colors.hairline,
            },
          ]}
        >
          <View
            style={[
              styles.readingProgressFill,
              {
                width: progressBar.widthPercent,
                height: progressBar.height,
                borderRadius: progressBar.borderRadius,
                backgroundColor: theme.colors.actionTint,
              },
            ]}
          />
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 2,
  },
  metaItemsGroup: { flex: 1, flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 },
  metaItem: { flexDirection: "row", alignItems: "center", gap: 4 },
  microIndicatorsRow: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },
  microIndicatorItem: { alignItems: "center", justifyContent: "center" },
  unreadDot: { position: "absolute" },
  divider: { position: "absolute", bottom: 0, height: StyleSheet.hairlineWidth },
  readingProgressTrack: { position: "absolute", bottom: 0, height: 2, borderRadius: 1, overflow: "hidden" },
  readingProgressFill: { height: 2, borderRadius: 1 },
  swipeTray: { flexDirection: "row", alignItems: "center", justifyContent: "center" },
  swipeActionSlot: { alignItems: "center", justifyContent: "center" },
  swipeActionCircle: { alignItems: "center", justifyContent: "center" },
  swipeFallbackGlyph: { fontSize: 15, fontWeight: "600" },
});
