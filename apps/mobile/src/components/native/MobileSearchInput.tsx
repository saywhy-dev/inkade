import { useInkadeTranslation } from "@inkade/i18n";
import { CloseCircleIcon } from "@solar-icons/react-native/linear/close-circle";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import React from "react";
import {
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import { MOBILE_NATIVE_I18N_KEYS } from "./i18n-keys.ts";
import {
  resolveCompactHitSlop,
  resolveMobilePressScale,
  resolveMobileTouchTarget,
} from "./native-primitive-helpers.ts";

export type MobileSearchInputVariant = "header" | "sheet" | "find" | "shell";

export interface MobileSearchInputProps {
  readonly value: string;
  readonly onChangeText: (text: string) => void;
  readonly placeholder: string;
  readonly variant?: MobileSearchInputVariant | undefined;
  readonly focused?: boolean | undefined;
  readonly onFocus?: (() => void) | undefined;
  readonly onBlur?: (() => void) | undefined;
  readonly onClear?: (() => void) | undefined;
  readonly onSubmitEditing?: (() => void) | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly inputRef?: React.Ref<React.ComponentRef<typeof TextInput>> | undefined;
  readonly trailing?: React.ReactNode | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
  readonly clearTestID?: string | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly clearAccessibilityLabel?: string | undefined;
  readonly accessibilityLiveRegion?: "none" | "polite" | "assertive" | undefined;
}

interface SearchVariantMetrics {
  readonly minHeight: number;
  readonly paddingHorizontal: number;
  readonly iconSize: number;
  readonly radiusKind: "pill" | "control";
  readonly bgKind: "subtleSurface" | "elevatedSurface" | "canvas";
}

const SEARCH_VARIANT_CONFIG: Readonly<Record<MobileSearchInputVariant, SearchVariantMetrics>> = {
  header: {
    minHeight: 44,
    paddingHorizontal: 12,
    iconSize: 16,
    radiusKind: "pill",
    bgKind: "subtleSurface",
  },
  sheet: {
    minHeight: 44,
    paddingHorizontal: 12,
    iconSize: 15,
    radiusKind: "control",
    bgKind: "subtleSurface",
  },
  find: {
    minHeight: 36,
    paddingHorizontal: 10,
    iconSize: 15,
    radiusKind: "control",
    bgKind: "elevatedSurface",
  },
  shell: {
    minHeight: 44,
    paddingHorizontal: 12,
    iconSize: 16,
    radiusKind: "control",
    bgKind: "canvas",
  },
};

function resolveSearchContainerRadius(theme: Pick<MobileTheme, "radii">, kind: "pill" | "control"): number {
  return kind === "pill" ? theme.radii.card : theme.radii.control;
}

function resolveSearchBackground(
  theme: Pick<MobileTheme, "colors">,
  bgKind: SearchVariantMetrics["bgKind"],
): string {
  switch (bgKind) {
    case "canvas":
      return theme.colors.canvas;
    case "elevatedSurface":
      return theme.colors.elevatedSurface;
    case "subtleSurface":
      return theme.colors.subtleSurface;
  }
}

/**
 * Shared mobile search input replacing handwritten search TextInputs across
 * modals, find-in-note bars, sheets, and diagnostic shells.
 */
export function MobileSearchInput({
  value,
  onChangeText,
  placeholder,
  variant = "header",
  focused = false,
  onFocus,
  onBlur,
  onClear,
  onSubmitEditing,
  autoFocus = false,
  inputRef,
  trailing,
  style,
  testID,
  clearTestID,
  accessibilityLabel,
  clearAccessibilityLabel,
  accessibilityLiveRegion,
}: MobileSearchInputProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const metrics = SEARCH_VARIANT_CONFIG[variant];
  const minTouch = resolveMobileTouchTarget(theme);
  const clearHitSlop = resolveCompactHitSlop(
    32,
    minTouch,
    Math.max(8, Math.ceil((minTouch - 32) / 2)),
  );

  const handleClear = (): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    if (onClear) {
      onClear();
      return;
    }
    onChangeText("");
  };

  return (
    <View
      style={[
        styles.container,
        {
          minHeight: metrics.minHeight,
          paddingHorizontal: metrics.paddingHorizontal,
          backgroundColor: resolveSearchBackground(theme, metrics.bgKind),
          borderColor: focused ? theme.colors.actionTint : theme.colors.surfaceRim,
          borderRadius: resolveSearchContainerRadius(theme, metrics.radiusKind),
          borderWidth: focused ? 1 : theme.borderWidth,
        },
        style,
      ]}
    >
      <MagnifierIcon size={metrics.iconSize} color={theme.colors.mutedForeground} />
      <TextInput
        ref={inputRef}
        testID={testID}
        value={value}
        onChangeText={onChangeText}
        onFocus={onFocus}
        onBlur={onBlur}
        onSubmitEditing={onSubmitEditing}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.mutedForeground}
        cursorColor={theme.colors.actionTint}
        selectionColor={theme.colors.actionTintSubtle}
        keyboardAppearance={theme.isDark ? "dark" : "light"}
        returnKeyType="search"
        clearButtonMode="never"
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus={autoFocus}
        maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
        accessibilityLabel={accessibilityLabel ?? placeholder}
        accessibilityLiveRegion={accessibilityLiveRegion}
        style={[
          styles.input,
          { color: theme.colors.foreground, fontSize: variant === "find" ? 14 : 15 },
        ]}
      />
      {value.length > 0 ? (
        <Pressable
          testID={clearTestID}
          accessibilityRole="button"
          accessibilityLabel={clearAccessibilityLabel ?? t(MOBILE_NATIVE_I18N_KEYS.shell.clearSearchAria)}
          hitSlop={clearHitSlop}
          onPress={handleClear}
          style={({ pressed }) => [
            styles.clearBtn,
            {
              minWidth: 32,
              minHeight: 32,
              transform: [{ scale: resolveMobilePressScale(theme, pressed) }],
            },
            pressed ? { opacity: 0.68 } : undefined,
          ]}
        >
          <CloseCircleIcon size={17} color={theme.colors.mutedForeground} />
        </Pressable>
      ) : null}
      {trailing}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  input: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 8,
    lineHeight: 20,
  },
  clearBtn: {
    padding: 2,
    justifyContent: "center",
    alignItems: "center",
  },
});
