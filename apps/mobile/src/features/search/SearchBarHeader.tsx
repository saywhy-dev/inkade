import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import React from "react";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { MobileSearchInput } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface SearchBarHeaderProps {
  readonly query: string;
  readonly onChangeQuery: (next: string) => void;
  readonly onClear: () => void;
  readonly onClose: () => void;
  readonly onSubmit: () => void;
  readonly inputRef: React.RefObject<React.ComponentRef<typeof TextInput> | null>;
}

export function SearchBarHeader({
  query,
  onChangeQuery,
  onClear,
  onClose,
  onSubmit,
  inputRef,
}: SearchBarHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.94;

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
          pressed
            ? {
                backgroundColor: theme.colors.subtleSurface,
                transform: [{ scale: pressScale }],
              }
            : undefined,
        ]}
      >
        <AltArrowLeftIcon size={22} color={theme.colors.foreground} />
      </Pressable>

      <MobileSearchInput
        variant="header"
        testID="search-text-input"
        clearTestID="search-clear-btn"
        inputRef={inputRef}
        value={query}
        onChangeText={onChangeQuery}
        onClear={onClear}
        onSubmitEditing={onSubmit}
        autoFocus
        placeholder={t("mobile.common.searchPlaceholder")}
        style={styles.searchInputFlex}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  searchHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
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
  searchInputFlex: {
    flex: 1,
    minWidth: 0,
  },
});
