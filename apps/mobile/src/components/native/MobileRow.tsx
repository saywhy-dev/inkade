import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  MobileRowDecorations,
  MobileRowMetaBar,
  renderMobileRowSwipeActions,
  type MobileRowMetaItem,
  type MobileRowMetaTone,
  type MobileRowMicroIndicator,
} from "./MobileRowSwipeActions.tsx";
import {
  resolveRowBackground,
  resolveRowReadingProgressBar,
  resolveRowSurfaceColor,
  shouldRenderRowDivider,
  type MobileRowSurface,
} from "./native-primitive-helpers.ts";
import {
  resolveMobilePressScale,
} from "./native-primitive-helpers.ts";
import {
  resolveReanimatedSwipeable,
  type MobileSwipeAction,
} from "./swipeable-adapter.ts";

export type MobileRowDensity = "default" | "card";
export type MobileRowInset = "none" | "screen";
export type { MobileRowMetaItem, MobileRowMetaTone, MobileRowMicroIndicator, MobileRowSurface };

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
  readonly inset?: MobileRowInset | undefined;
  readonly surface?: MobileRowSurface | undefined;
  readonly showDivider?: boolean | undefined;
  readonly selected?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly onPress?: (() => void) | undefined;
  readonly onPressIn?: (() => void) | undefined;
  readonly onLongPress?: (() => void) | undefined;
  readonly leftSwipeActions?: readonly MobileSwipeAction[] | undefined;
  readonly rightSwipeActions?: readonly MobileSwipeAction[] | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly accessibilityHint?: string | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
}

function renderRowTitle(title: string | React.ReactNode, theme: MobileTheme): React.ReactNode {
  if (typeof title !== "string") return title;
  return (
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
  );
}

function wrapRowWithSwipeable(args: {
  readonly rowBody: React.ReactElement;
  readonly leftSwipeActions?: readonly MobileSwipeAction[] | undefined;
  readonly rightSwipeActions?: readonly MobileSwipeAction[] | undefined;
  readonly theme: MobileTheme;
  readonly hapticsEnabled: boolean;
}): React.ReactElement {
  const { rowBody, leftSwipeActions, rightSwipeActions, theme, hapticsEnabled } = args;
  const hasLeft = Boolean(leftSwipeActions && leftSwipeActions.length > 0);
  const hasRight = Boolean(rightSwipeActions && rightSwipeActions.length > 0);
  if (!hasLeft && !hasRight) return rowBody;

  const Swipeable = resolveReanimatedSwipeable();
  if (!Swipeable) return rowBody;

  return (
    <Swipeable
      friction={2}
      overshootLeft={false}
      overshootRight={false}
      renderLeftActions={
        hasLeft && leftSwipeActions
          ? (_progress, _translation, methods) =>
              renderMobileRowSwipeActions(leftSwipeActions, theme, hapticsEnabled, methods)
          : undefined
      }
      renderRightActions={
        hasRight && rightSwipeActions
          ? (_progress, _translation, methods) =>
              renderMobileRowSwipeActions(rightSwipeActions, theme, hapticsEnabled, methods)
          : undefined
      }
    >
      {rowBody}
    </Swipeable>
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
  inset = "none",
  surface = "canvas",
  showDivider = true,
  selected = false,
  disabled = false,
  onPress,
  onPressIn,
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
  const [leadingWidth, setLeadingWidth] = useState(0);

  const minHeight =
    density === "card" ? theme.spacing.cardRowMinHeight : theme.spacing.rowMinHeight;
  const visibleMeta = (meta ?? []).slice(0, 3);
  const visibleMicroIndicators = (microIndicators ?? []).slice(0, 3);
  const progressBar = resolveRowReadingProgressBar(readingProgress);
  const renderDivider = shouldRenderRowDivider(showDivider, Boolean(progressBar));
  const interactive = Boolean(onPress || onLongPress) && !disabled;
  const opaqueSurfaceBg = resolveRowSurfaceColor(theme, surface);
  const shouldAlignLeadingTop = alignLeadingToTop ?? Boolean(leading && subtitle);
  const horizontalPadding = inset === "screen" ? theme.spacing.screenX : 0;
  const dividerLeadingOffset = leading ? (leadingWidth > 0 ? leadingWidth : 24) + 12 : 0;

  const rowBody = (
    <View style={[styles.wrapper, { backgroundColor: opaqueSurfaceBg }]}>
      <Pressable
        testID={testID}
        accessibilityRole={interactive ? "button" : undefined}
        accessibilityLabel={accessibilityLabel ?? (typeof title === "string" ? title : undefined)}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ disabled, selected }}
        disabled={!interactive}
        onPressIn={interactive ? onPressIn : undefined}
        onPress={
          onPress
            ? () => {
                void triggerSelectionHaptic(hapticsEnabled);
                onPress();
              }
            : undefined
        }
        onLongPress={
          onLongPress
            ? () => {
                void triggerSelectionHaptic(hapticsEnabled);
                onLongPress();
              }
            : undefined
        }
        style={({ pressed }) => [
          styles.row,
          shouldAlignLeadingTop ? styles.rowTopAligned : undefined,
          {
            minHeight,
            paddingHorizontal: horizontalPadding,
            backgroundColor: resolveRowBackground(theme, selected, interactive && pressed, surface),
            opacity: disabled ? 0.5 : 1,
            transform: [{ scale: resolveMobilePressScale(theme, interactive && pressed) }],
          },
          style,
        ]}
      >
        {leading ? (
          <View
            onLayout={(event) => {
              const measured = Math.round(event.nativeEvent.layout.width);
              if (measured > 0 && measured !== leadingWidth) setLeadingWidth(measured);
            }}
            style={[styles.leading, shouldAlignLeadingTop ? styles.leadingTopAligned : undefined]}
          >
            {leading}
          </View>
        ) : null}

        <View style={styles.content}>
          {renderRowTitle(title, theme)}
          {renderRowSubtitle(subtitle, theme)}

          <MobileRowMetaBar
            meta={visibleMeta}
            microIndicators={visibleMicroIndicators}
            theme={theme}
            testID={testID}
          />
        </View>

        {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
      </Pressable>

      <MobileRowDecorations
        unreadDot={unreadDot}
        renderDivider={renderDivider}
        progressBar={progressBar}
        horizontalInset={horizontalPadding}
        dividerLeft={horizontalPadding + dividerLeadingOffset}
        dividerRight={horizontalPadding}
        theme={theme}
        testID={testID}
      />
    </View>
  );

  return wrapRowWithSwipeable({
    rowBody,
    leftSwipeActions,
    rightSwipeActions,
    theme,
    hapticsEnabled,
  });
}

const styles = StyleSheet.create({
  wrapper: { width: "100%", position: "relative" },
  row: { flexDirection: "row", alignItems: "center", paddingVertical: 11, gap: 12 },
  rowTopAligned: { alignItems: "flex-start" },
  leading: { flexShrink: 0, alignItems: "center", justifyContent: "center" },
  leadingTopAligned: { marginTop: 2 },
  content: { flex: 1, gap: 3 },
  trailing: { flexShrink: 0, alignItems: "flex-end", justifyContent: "center" },
});
