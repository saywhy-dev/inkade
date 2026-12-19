import { useInkadeTranslation } from "@inkade/i18n";
import { CompassIcon } from "@solar-icons/react-native/linear/compass";
import { useRouter } from "expo-router";
import React from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileEmptyState,
  MobileHeader,
  MobileScreen,
} from "../src/components/native/index.ts";
import { navigateBackOrFallback, navigateToTab } from "../src/navigation/mobile-navigation.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

/**
 * Fallback screen rendered for unmatched deep-link or Expo Router paths, letting the user
 * return safely to the previous screen or unwind to Library.
 */
export default function NotFoundScreen(): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <MobileScreen surface="groupedCanvas" testID="not-found-screen">
      <MobileHeader
        variant="detail"
        title={t("common.notFoundTitle")}
        onBack={() => navigateBackOrFallback(router, "/(tabs)/library")}
      />
      <View style={styles.center}>
        <MobileEmptyState
          testID="not-found-empty-state"
          title={t("common.notFoundTitle")}
          description={t("common.notFoundDesc")}
          icon={<CompassIcon size={24} color={theme.colors.mutedForeground} />}
          actionLabel={t("common.notFoundBackLibrary")}
          onAction={() => navigateToTab(router, "library")}
        />
      </View>
    </MobileScreen>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 20,
  },
});
