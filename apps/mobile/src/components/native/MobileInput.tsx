import React, { useState } from "react";
import {
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import { resolveMobileTouchTarget } from "./native-primitive-helpers.ts";

export type MobileInputVariant = "default" | "borderless";

export interface MobileInputProps {
  readonly value: string;
  readonly onChangeText: (text: string) => void;
  readonly placeholder?: string | undefined;
  readonly label?: string | undefined;
  readonly variant?: MobileInputVariant | undefined;
  readonly error?: string | null | undefined;
  readonly helperText?: string | undefined;
  readonly multiline?: boolean | undefined;
  readonly editable?: boolean | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly secureTextEntry?: boolean | undefined;
  readonly autoCapitalize?: TextInputProps["autoCapitalize"];
  readonly autoCorrect?: boolean | undefined;
  readonly keyboardType?: TextInputProps["keyboardType"];
  readonly returnKeyType?: TextInputProps["returnKeyType"];
  readonly maxLength?: number | undefined;
  readonly numberOfLines?: number | undefined;
  readonly onSubmitEditing?: (() => void) | undefined;
  readonly onFocus?: (() => void) | undefined;
  readonly onBlur?: (() => void) | undefined;
  readonly onSelectionChange?:
    | ((selection: { readonly start: number; readonly end: number }) => void)
    | undefined;
  readonly inputRef?: React.Ref<React.ComponentRef<typeof TextInput>> | undefined;
  readonly leading?: React.ReactNode | undefined;
  readonly trailing?: React.ReactNode | undefined;
  readonly testID?: string | undefined;
  readonly containerTestID?: string | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly accessibilityHint?: string | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly inputStyle?: StyleProp<TextStyle> | undefined;
}

function resolveInputBorderColor(
  theme: Pick<MobileTheme, "colors">,
  focused: boolean,
  hasError: boolean,
): string {
  if (hasError) return theme.colors.destructive;
  if (focused) return theme.colors.actionTint;
  return theme.colors.surfaceRim;
}

/**
 * Canonical mobile text input with locked control radius, touch target floor,
 * focus/error borders, and optional label, helper text, and leading/trailing slots.
 */
export function MobileInput({
  value,
  onChangeText,
  placeholder,
  label,
  variant = "default",
  error,
  helperText,
  multiline = false,
  editable = true,
  autoFocus = false,
  secureTextEntry = false,
  autoCapitalize,
  autoCorrect,
  keyboardType,
  returnKeyType,
  maxLength,
  numberOfLines,
  onSubmitEditing,
  onFocus,
  onBlur,
  onSelectionChange,
  inputRef,
  leading,
  trailing,
  testID,
  containerTestID,
  accessibilityLabel,
  accessibilityHint,
  style,
  inputStyle,
}: MobileInputProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const [focused, setFocused] = useState(false);
  const hasError = Boolean(error);
  const isBorderless = variant === "borderless";
  const minHeight = Math.max(
    multiline ? 96 : 44,
    isBorderless ? 0 : resolveMobileTouchTarget(theme),
  );
  let containerBorderWidth = StyleSheet.hairlineWidth;
  if (isBorderless) containerBorderWidth = 0;
  else if (focused || hasError) containerBorderWidth = 1.5;
  let footnoteNode: React.ReactElement | null = null;
  if (error) {
    footnoteNode = (
      <Text
        testID={testID ? `${testID}-error` : undefined}
        accessibilityLiveRegion="polite"
        maxFontSizeMultiplier={1.25}
        style={[styles.helper, { color: theme.colors.destructive }]}
      >
        {error}
      </Text>
    );
  } else if (helperText) {
    footnoteNode = (
      <Text
        maxFontSizeMultiplier={1.25}
        style={[styles.helper, { color: theme.colors.mutedForeground }]}
      >
        {helperText}
      </Text>
    );
  }

  return (
    <View style={[styles.field, style]}>
      {label ? (
        <Text
          maxFontSizeMultiplier={1.25}
          style={[styles.label, { color: theme.colors.foreground }]}
        >
          {label}
        </Text>
      ) : null}
      <View
        testID={containerTestID}
        style={[
          styles.container,
          isBorderless ? styles.borderlessContainer : undefined,
          {
            minHeight,
            backgroundColor: isBorderless ? "transparent" : theme.colors.subtleSurface,
            borderColor: isBorderless
              ? "transparent"
              : resolveInputBorderColor(theme, focused, hasError),
            borderWidth: containerBorderWidth,
            borderRadius: isBorderless ? 0 : theme.radii.control,
            opacity: editable ? 1 : 0.55,
          },
        ]}
      >
        {leading}
        <TextInput
          ref={inputRef}
          testID={testID}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={theme.colors.mutedForeground}
          cursorColor={theme.colors.actionTint}
          selectionColor={theme.colors.actionTintSubtle}
          keyboardAppearance={theme.isDark ? "dark" : "light"}
          multiline={multiline}
          editable={editable}
          autoFocus={autoFocus}
          secureTextEntry={secureTextEntry}
          autoCapitalize={autoCapitalize}
          autoCorrect={autoCorrect}
          keyboardType={keyboardType}
          returnKeyType={returnKeyType}
          maxLength={maxLength}
          numberOfLines={numberOfLines}
          maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
          onSubmitEditing={onSubmitEditing}
          onFocus={() => {
            setFocused(true);
            onFocus?.();
          }}
          onBlur={() => {
            setFocused(false);
            onBlur?.();
          }}
          onSelectionChange={(event) => {
            const selection = event.nativeEvent.selection;
            onSelectionChange?.({ start: selection.start, end: selection.end });
          }}
          accessibilityLabel={accessibilityLabel ?? label ?? placeholder}
          accessibilityHint={accessibilityHint}
          accessibilityState={{ disabled: !editable }}
          style={[
            styles.input,
            {
              color: theme.colors.foreground,
              textAlignVertical: multiline ? "top" : "center",
            },
            multiline ? styles.multilineInput : undefined,
            inputStyle,
          ]}
        />
        {trailing}
      </View>
      {footnoteNode}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: 6 },
  label: { fontSize: 14, lineHeight: 19, fontWeight: "600" },
  container: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  borderlessContainer: {
    paddingHorizontal: 0,
    paddingVertical: 0,
  },
  input: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 4,
    fontSize: 15,
    lineHeight: 20,
  },
  multilineInput: {
    paddingTop: 4,
    paddingBottom: 4,
  },
  helper: { fontSize: 12.5, lineHeight: 17 },
});
