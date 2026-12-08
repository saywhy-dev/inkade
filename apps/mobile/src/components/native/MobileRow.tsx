import React from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  resolveRowBackground,
  resolveRowSurfaceColor,
  type MobileRowSurface,
} from "./native-primitive-helpers.ts";
import {
  resolveReanimatedSwipeable,
  type MobileSwipeAction,
  type MobileSwipeActionTone,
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

export interface MobileRowProps {
  readonly title: string | React.ReactNode;
  readonly subtitle?: string | React.ReactNode | undefined;
  readonly meta?: readonly MobileRowMetaItem[] | undefined;
  readonly leading?: React.ReactNode | undefined;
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
      return theme.colors.subtleText;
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

function resolveSwipeColors(
  theme: MobileTheme,
  tone: MobileSwipeActionTone | undefined,
): { readonly bg: string; readonly fg: string } {
  switch (tone) {
    case "primary":
      return { bg: theme.colors.primary, fg: theme.colors.onPrimary };
    case "success":
      return { bg: theme.colors.success, fg: "#ffffff" };
    case "warning":
      return { bg: theme.colors.warning, fg: "#ffffff" };
    case "destructive":
      return { bg: theme.colors.destructive, fg: theme.isDark ? "#18181b" : "#ffffff" };
    default:
      return { bg: theme.colors.mutedForeground, fg: "#ffffff" };
  }
}

function renderSwipeActionGroup(
  actions: readonly MobileSwipeAction[],
  theme: MobileTheme,
  hapticsEnabled: boolean,
  closeHandle: SwipeableCloseHandle,
): React.ReactElement {
  return (
    <View style={styles.swipeTray}>
      {actions.map((action) => {
        const colors = resolveSwipeColors(theme, action.tone);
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
            style={({ pressed }) => [
              styles.swipeActionBtn,
              {
                backgroundColor: colors.bg,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            {action.icon}
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.15}
              style={[styles.swipeActionLabel, { color: colors.fg }]}
            >
              {action.label}
            </Text>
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
  leading,
  trailing,
  density = "default",
  surface = "card",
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
  const interactive = Boolean(onPress || onLongPress) && !disabled;
  const opaqueSurfaceBg = resolveRowSurfaceColor(theme, surface);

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
          {
            minHeight,
            paddingHorizontal: theme.spacing.screenX,
            backgroundColor: resolveRowBackground(theme, selected, interactive && pressed, surface),
            opacity: disabled ? 0.5 : 1,
          },
          style,
        ]}
      >
        {leading ? <View style={styles.leading}>{leading}</View> : null}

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

          {visibleMeta.length > 0 ? (
            <View style={styles.metaRow}>
              {visibleMeta.map((item) => (
                <View key={item.key} style={styles.metaItem}>
                  {item.icon}
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                    style={{
                      fontSize: theme.typography.caption.fontSize,
                      lineHeight: theme.typography.caption.lineHeight,
                      fontWeight: theme.typography.caption.fontWeight,
                      color: resolveMetaColor(theme, item.tone),
                    }}
                  >
                    {item.label}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>

        {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
      </Pressable>

      {showDivider ? (
        <View
          style={[
            styles.divider,
            {
              marginLeft: theme.spacing.screenX,
              backgroundColor: theme.colors.border,
            },
          ]}
        />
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
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 11,
    gap: 12,
  },
  leading: {
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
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
    flexWrap: "wrap",
    gap: 10,
    marginTop: 2,
  },
  metaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
  swipeTray: {
    flexDirection: "row",
    alignItems: "stretch",
  },
  swipeActionBtn: {
    minWidth: 74,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  swipeActionLabel: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: "600",
  },
});
