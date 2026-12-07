import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import { CloseCircleIcon } from "@solar-icons/react-native/linear/close-circle";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface SearchBarHeaderProps {
  readonly query: string;
  readonly onChangeQuery: (next: string) => void;
  readonly onClear: () => void;
  readonly onClose: () => void;
  readonly inputRef: React.RefObject<React.ComponentRef<typeof TextInput> | null>;
}

export function SearchBarHeader({
  query,
  onChangeQuery,
  onClear,
  onClose,
  inputRef,
}: SearchBarHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [inputFocused, setInputFocused] = useState(true);

  return (
    <View
      style={[
        styles.searchHeader,
        { paddingHorizontal: theme.spacing.screenX },
      ]}
    >
      <Pressable
        testID="search-back-btn"
        accessibilityRole="button"
        accessibilityLabel={t("mobile.common.back")}
        onPress={onClose}
        style={({ pressed }) => [
          styles.backBtn,
          pressed ? { backgroundColor: theme.colors.surfaceActive } : undefined,
        ]}
      >
        <AltArrowLeftIcon size={22} color={theme.colors.foreground} />
      </Pressable>

      <View
        style={[
          styles.inputShell,
          {
            backgroundColor: theme.colors.card,
            borderColor: inputFocused ? theme.colors.primary : theme.colors.border,
            borderWidth: theme.borderWidth,
            borderRadius: theme.radii.control,
          },
        ]}
      >
        <MagnifierIcon size={18} color={theme.colors.mutedForeground} />
        <TextInput
          ref={inputRef}
          testID="search-text-input"
          value={query}
          onChangeText={onChangeQuery}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          placeholder={t("mobile.common.searchPlaceholder")}
          placeholderTextColor={theme.colors.mutedForeground}
          cursorColor={theme.colors.primary}
          onFocus={() => setInputFocused(true)}
          onBlur={() => setInputFocused(false)}
          style={[
            styles.textInput,
            {
              color: theme.colors.foreground,
            },
          ]}
        />
        {query.length > 0 ? (
          <Pressable
            testID="search-clear-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.shell.clearSearchAria")}
            onPress={onClear}
            style={styles.clearBtn}
          >
            <CloseCircleIcon size={20} color={theme.colors.mutedForeground} />
          </Pressable>
        ) : null}
      </View>

      <Pressable
        testID="search-cancel-btn"
        accessibilityRole="button"
        accessibilityLabel={t("mobile.common.cancel")}
        onPress={onClose}
        style={({ pressed }) => [
          styles.cancelBtn,
          { opacity: pressed ? 0.65 : 1 },
        ]}
      >
        <Text
          maxFontSizeMultiplier={1.25}
          style={[styles.cancelLabel, { color: theme.colors.primary }]}
        >
          {t("mobile.common.cancel")}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  searchHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingBottom: 10,
  },
  backBtn: {
    minWidth: 48,
    minHeight: 48,
    marginLeft: -12,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  inputShell: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 12,
    paddingRight: 2,
  },
  textInput: {
    flex: 1,
    fontSize: 16.5,
    lineHeight: 22,
    paddingVertical: 10,
  },
  clearBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  cancelBtn: {
    minHeight: 48,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  cancelLabel: {
    fontSize: 15.5,
    lineHeight: 20,
    fontWeight: "600",
  },
});
