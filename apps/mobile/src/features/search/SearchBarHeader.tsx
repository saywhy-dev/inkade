import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import React from "react";
import { StyleSheet, View } from "react-native";
import { MobileButton, MobileSearchInput } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export type SearchInputRefProp = React.ComponentProps<typeof MobileSearchInput>["inputRef"];

export interface SearchBarHeaderProps {
  readonly query: string;
  readonly onChangeQuery: (next: string) => void;
  readonly onClear: () => void;
  readonly onClose: () => void;
  readonly onSubmit: () => void;
  readonly inputRef: SearchInputRefProp;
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

  return (
    <View
      style={[
        styles.searchHeader,
        { paddingHorizontal: theme.spacing.screenX },
      ]}
    >
      <MobileButton
        testID="search-back-btn"
        variant="ghost"
        size="md"
        iconOnly
        accessibilityLabel={t("mobile.common.back")}
        icon={<AltArrowLeftIcon size={22} color={theme.colors.foreground} />}
        onPress={onClose}
      />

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
  searchInputFlex: {
    flex: 1,
    minWidth: 0,
  },
});
