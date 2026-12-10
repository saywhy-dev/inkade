import { useInkadeTranslation } from "@inkade/i18n";
import { router } from "expo-router";
import React, { useCallback } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MobileHeader } from "../src/components/native/index.ts";
import { NativeTasksList } from "../src/features/tasks/NativeTasksList.tsx";
import { useRequireMobileConnection } from "../src/shell/useRequireMobileConnection.tsx";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

export default function MobileTasksScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const connectionGate = useRequireMobileConnection();

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/library");
    }
  }, []);

  if (connectionGate) return connectionGate;

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.canvas,
          paddingBottom: insets.bottom,
        },
      ]}
    >
      <MobileHeader
        variant="detail"
        title={t("mobile.library.viewTasks")}
        onBack={handleBack}
        testID="tasks-header"
      />
      <NativeTasksList
        bottomPadding={24}
        toastBottomOffset={12}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
