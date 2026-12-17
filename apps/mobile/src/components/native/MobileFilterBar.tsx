import React, { useId } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { MobileChip } from "./MobileChip.tsx";
import {
  resolveMobileScreenBackground,
  useMobileScreenSurface,
  type MobileScreenSurface,
} from "./MobileScreen.tsx";

export interface MobileFilterOption<T extends string = string> {
  readonly key: T;
  readonly label: string;
  readonly count?: number | undefined;
  readonly dotColor?: string | undefined;
  readonly icon?: React.ReactNode | undefined;
  readonly testID?: string | undefined;
  readonly accessibilityLabel?: string | undefined;
}

export interface MobileFilterBarProps<T extends string = string> {
  readonly options: readonly MobileFilterOption<T>[];
  readonly selectedKey: T | null;
  readonly allKey?: T | undefined;
  readonly toggleDeselect?: boolean | undefined;
  readonly onSelect: (nextKey: T | null) => void;
  readonly leadingAction?: React.ReactNode | undefined;
  readonly horizontalPadding?: number | undefined;
  readonly surface?: MobileScreenSurface | undefined;
  readonly fadeColor?: string | undefined;
  readonly testID?: string | undefined;
}

/**
 * Resolves the next active filter value with consistent chip toggle-deselect
 * and explicit "All" reset semantics across tabs.
 */
export function resolveFilterBarNextValue<T extends string>(input: {
  readonly activeKey: T | null;
  readonly tappedKey: T;
  readonly allKey?: T | undefined;
  readonly toggleDeselect?: boolean | undefined;
}): T | null {
  if (input.allKey !== undefined && input.tappedKey === input.allKey) {
    return input.allKey;
  }
  if (input.toggleDeselect !== false && input.activeKey === input.tappedKey) {
    return input.allKey ?? null;
  }
  return input.tappedKey;
}

function FilterBarRightFade({ canvasColor }: { readonly canvasColor: string }): React.ReactElement {
  const rawId = useId();
  const gradientId = `inkade-mobile-filter-bar-fade-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <View pointerEvents="none" style={styles.rightFade}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0%" stopColor={canvasColor} stopOpacity="0" />
            <Stop offset="100%" stopColor={canvasColor} stopOpacity="1" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradientId})`} />
      </Svg>
    </View>
  );
}

/**
 * Shared horizontal chip filter bar with optional leading picker slot,
 * uniform toggle-deselect semantics, and a trailing edge dissolve gradient.
 */
export function MobileFilterBar<T extends string>({
  options,
  selectedKey,
  allKey,
  toggleDeselect = true,
  onSelect,
  leadingAction,
  horizontalPadding,
  surface,
  fadeColor,
  testID,
}: MobileFilterBarProps<T>): React.ReactElement {
  const { theme } = useMobileTheme();
  const contextSurface = useMobileScreenSurface();
  const padX = horizontalPadding ?? theme.spacing.screenX;
  const resolvedFadeColor =
    fadeColor ?? resolveMobileScreenBackground(theme, surface ?? contextSurface);

  return (
    <View testID={testID} style={styles.wrapper}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[
          styles.track,
          { paddingLeft: padX, paddingRight: padX + 16 },
        ]}
        style={styles.scroll}
      >
        {leadingAction}
        {options.map((option) => {
          const isSelected =
            selectedKey === option.key || (selectedKey === null && option.key === allKey);
          return (
            <MobileChip
              key={option.key}
              testID={option.testID}
              label={option.label}
              count={option.count}
              dotColor={option.dotColor}
              icon={option.icon}
              selected={isSelected}
              accessibilityLabel={option.accessibilityLabel}
              onPress={() => {
                const next = resolveFilterBarNextValue({
                  activeKey: selectedKey,
                  tappedKey: option.key,
                  allKey,
                  toggleDeselect,
                });
                onSelect(next);
              }}
            />
          );
        })}
      </ScrollView>
      <FilterBarRightFade canvasColor={resolvedFadeColor} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: "relative",
  },
  scroll: {
    flexGrow: 0,
  },
  track: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 4,
  },
  rightFade: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: 0,
    width: 24,
  },
});
