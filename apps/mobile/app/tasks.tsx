import { useInkadeTranslation } from "@inkade/i18n";
import { router } from "expo-router";
import React, { useCallback } from "react";
import { StyleSheet, View } from "react-native";
import { MobileHeader } from "../src/components/native/index.ts";
import { NativeTasksList } from "../src/features/tasks/NativeTasksList.tsx";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

export default function MobileTasksScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/library");
    }
  }, []);

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.ground }]}>
      <MobileHeader
        variant="detail"
        title={t("mobile.library.viewTasks")}
        onBack={handleBack}
        testID="tasks-header"
      />
      <NativeTasksList bottomPadding={48} toastBottomOffset={24} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
