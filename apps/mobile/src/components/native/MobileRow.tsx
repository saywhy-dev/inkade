import React from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  resolveRowBackground,
  resolveRowReadingProgressBar,
  resolveRowReadingProgressTrackInsets,
  resolveRowSurfaceColor,
  resolveRowUnreadDotLayout,
  resolveSwipeCircleColors,
  resolveSwipeTileMetrics,
  shouldRenderRowDivider,
  type MobileRowSurface,
} from "./native-primitive-helpers.ts";
import {
  resolveReanimatedSwipeable,
  type MobileSwipeAction,
  type SwipeableCloseHandle,
} from "./swipeable-adapter.ts";

export type MobileRowDensity = "default" | "card";
export type MobileRowMetaTone = "default" | "accent" | "success" | "warning" | "destructive";
export type { MobileRowSurface };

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

export interface MobileRowProps {
  readonly title: string | React.ReactNode;
  readonly subtitle?: string | React.ReactNode | undefined;
  readonly meta?: readonly MobileRowMetaItem[] | undefined;
  readonly microIndicators?: readonly MobileRowMicroIndicator[] | undefined;
  readonly readingProgress?: number | undefined;
  readonly unreadDot?: boolean | undefined;
  readonly leading?: React.ReactNode | undefined;
  readonly alignLeadingToTop?: boolean | undefined;
  readonly trailing?: React.ReactNode | undefined;
  readonly density?: MobileRowDensity | undefined;
  readonly surface?: MobileRowSurface | undefined;
  readonly showDivider?: boolean | undefined;
  readonly selected?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly onPress?: (() => void) | undefined;
  readonly onLongPress?: (() => void) | undefined;
  readonly leftSwipeActions?: readonly MobileSwipeAction[] | undefined;
  readonly rightSwipeActions?: readonly MobileSwipeAction[] | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly accessibilityHint?: string | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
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
    return React.cloneElement(icon, {
      color,
      size: icon.props.size ?? iconSize,
    });
  }
  if (icon !== undefined && icon !== null) {
    return icon;
  }
  return (
    <Text
      numberOfLines={1}
      maxFontSizeMultiplier={1.15}
      style={[styles.swipeFallbackGlyph, { color }]}
    >
      {fallbackLabel.slice(0, 1)}
    </Text>
  );
}

function renderSwipeActionGroup(
  actions: readonly MobileSwipeAction[],
  theme: MobileTheme,
  hapticsEnabled: boolean,
  closeHandle: SwipeableCloseHandle,
): React.ReactElement {
  const metrics = resolveSwipeTileMetrics(theme);
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.92;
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
            style={[
              styles.swipeActionSlot,
              {
                width: metrics.slotSize,
                minHeight: metrics.slotSize,
              },
            ]}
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
                    transform: [{ scale: pressed ? pressScale : 1 }],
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

function renderRowSubtitle(
  subtitle: string | React.ReactNode | undefined,
  theme: MobileTheme,
): React.ReactNode {
  if (!subtitle) return null;
  if (typeof subtitle !== "string") return subtitle;
  return (
    <Text
      numberOfLines={2}
      maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
      style={{
        fontSize: theme.typography.bodySecondary.fontSize,
        lineHeight: theme.typography.bodySecondary.lineHeight,
        fontWeight: theme.typography.bodySecondary.fontWeight,
        color: theme.colors.mutedForeground,
      }}
    >
      {subtitle}
    </Text>
  );
}

export function MobileRow({
  title,
  subtitle,
  meta,
  microIndicators,
  readingProgress,
  unreadDot = false,
  leading,
  alignLeadingToTop,
  trailing,
  density = "default",
  surface = "canvas",
  showDivider = true,
  selected = false,
  disabled = false,
  onPress,
  onLongPress,
  leftSwipeActions,
  rightSwipeActions,
  accessibilityLabel,
  accessibilityHint,
  style,
  testID,
}: MobileRowProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const minHeight =
    density === "card" ? theme.spacing.cardRowMinHeight : theme.spacing.rowMinHeight;
  const visibleMeta = (meta ?? []).slice(0, 3);
  const visibleMicroIndicators = (microIndicators ?? []).slice(0, 3);
  const progressBar = resolveRowReadingProgressBar(readingProgress);
  const progressTrackInsets = resolveRowReadingProgressTrackInsets(theme.spacing.screenX);
  const unreadDotLayout = resolveRowUnreadDotLayout();
  const renderDivider = shouldRenderRowDivider(showDivider, Boolean(progressBar));
  const interactive = Boolean(onPress || onLongPress) && !disabled;
  const opaqueSurfaceBg = resolveRowSurfaceColor(theme, surface);
  const shouldAlignLeadingTop = alignLeadingToTop ?? Boolean(leading && subtitle);

  const rowBody = (
    <View style={[styles.wrapper, { backgroundColor: opaqueSurfaceBg }]}>
      <Pressable
        testID={testID}
        accessibilityRole={interactive ? "button" : undefined}
        accessibilityLabel={accessibilityLabel ?? (typeof title === "string" ? title : undefined)}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ disabled, selected }}
        disabled={!interactive}
        onPress={onPress}
        onLongPress={onLongPress}
        style={({ pressed }) => [
          styles.row,
          shouldAlignLeadingTop ? styles.rowTopAligned : undefined,
          {
            minHeight,
            paddingHorizontal: theme.spacing.screenX,
            backgroundColor: resolveRowBackground(theme, selected, interactive && pressed, surface),
            opacity: disabled ? 0.5 : 1,
          },
          style,
        ]}
      >
        {leading ? (
          <View style={[styles.leading, shouldAlignLeadingTop ? styles.leadingTopAligned : undefined]}>
            {leading}
          </View>
        ) : null}

        <View style={styles.content}>
          {typeof title === "string" ? (
            <Text
              numberOfLines={2}
              maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
              style={{
                fontSize: theme.typography.rowTitle.fontSize,
                lineHeight: theme.typography.rowTitle.lineHeight,
                fontWeight: theme.typography.rowTitle.fontWeight,
                color: theme.colors.foreground,
              }}
            >
              {title}
            </Text>
          ) : (
            title
          )}

          {renderRowSubtitle(subtitle, theme)}

          {visibleMeta.length > 0 || visibleMicroIndicators.length > 0 ? (
            <View style={styles.metaRow}>
              <View style={styles.metaItemsGroup}>
                {visibleMeta.map((item) => (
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

              {visibleMicroIndicators.length > 0 ? (
                <View
                  testID={testID ? `${testID}-micro-indicators` : undefined}
                  style={styles.microIndicatorsRow}
                >
                  {visibleMicroIndicators.map((indicator) => (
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
          ) : null}
        </View>

        {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
      </Pressable>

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
          style={[
            styles.divider,
            {
              marginHorizontal: theme.spacing.screenX,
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
    </View>
  );

  const hasLeft = Boolean(leftSwipeActions && leftSwipeActions.length > 0);
  const hasRight = Boolean(rightSwipeActions && rightSwipeActions.length > 0);
  if (!hasLeft && !hasRight) {
    return rowBody;
  }

  const Swipeable = resolveReanimatedSwipeable();
  if (!Swipeable) {
    return rowBody;
  }

  return (
    <Swipeable
      friction={2}
      overshootLeft={false}
      overshootRight={false}
      renderLeftActions={
        hasLeft && leftSwipeActions
          ? (_progress, _translation, methods) =>
              renderSwipeActionGroup(leftSwipeActions, theme, hapticsEnabled, methods)
          : undefined
      }
      renderRightActions={
        hasRight && rightSwipeActions
          ? (_progress, _translation, methods) =>
              renderSwipeActionGroup(rightSwipeActions, theme, hapticsEnabled, methods)
          : undefined
      }
    >
      {rowBody}
    </Swipeable>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    width: "100%",
    position: "relative",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 11,
    gap: 12,
  },
  rowTopAligned: {
    alignItems: "flex-start",
  },
  leading: {
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  leadingTopAligned: {
    marginTop: 2,
  },
  content: {
    flex: 1,
    gap: 3,
  },
  trailing: {
    flexShrink: 0,
    alignItems: "flex-end",
    justifyContent: "center",
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 2,
  },
  metaItemsGroup: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 10,
  },
  metaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  microIndicatorsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  microIndicatorItem: {
    alignItems: "center",
    justifyContent: "center",
  },
  unreadDot: {
    position: "absolute",
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
  readingProgressTrack: {
    position: "absolute",
    bottom: 0,
    height: 2,
    borderRadius: 1,
    overflow: "hidden",
  },
  readingProgressFill: {
    height: 2,
    borderRadius: 1,
  },
  swipeTray: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  swipeActionSlot: {
    alignItems: "center",
    justifyContent: "center",
  },
  swipeActionCircle: {
    alignItems: "center",
    justifyContent: "center",
  },
  swipeFallbackGlyph: {
    fontSize: 15,
    fontWeight: "600",
  },
});
