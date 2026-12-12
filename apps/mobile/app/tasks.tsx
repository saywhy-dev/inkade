import { asProjectId, asTaskId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AddIcon } from "@solar-icons/react-native/linear/add";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MobileHeader, type MobileHeaderAction } from "../src/components/native/index.ts";
import { NativeTasksList } from "../src/features/tasks/NativeTasksList.tsx";
import { useRequireMobileConnection } from "../src/shell/useRequireMobileConnection.tsx";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

export default function MobileTasksScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const connectionGate = useRequireMobileConnection();
  const params = useLocalSearchParams<{
    readonly projectId?: string | string[];
    readonly taskId?: string | string[];
  }>();
  const [createOpen, setCreateOpen] = useState(false);

  const projectId = useMemo(() => {
    const raw = firstParam(params.projectId)?.trim();
    return raw ? asProjectId(raw) : null;
  }, [params.projectId]);
  const initialTaskId = useMemo(() => {
    const raw = firstParam(params.taskId)?.trim();
    return raw ? asTaskId(raw) : null;
  }, [params.taskId]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/library");
    }
  }, []);

  const handleDetailClosed = useCallback(() => {
    router.setParams({ taskId: undefined });
  }, []);

  const headerActions = useMemo<readonly MobileHeaderAction[]>(
    () => [
      {
        key: "projects",
        icon: <FolderIcon size={20} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("projects.title"),
        testID: "tasks-open-projects-btn",
        onPress: () => router.push("/(tabs)/library?view=projects"),
      },
      {
        key: "create-task",
        icon: <AddIcon size={21} color={theme.colors.actionTint} />,
        accessibilityLabel: t("mobile.tasks.newTask"),
        testID: "tasks-create-btn",
        onPress: () => setCreateOpen(true),
      },
    ],
    [t, theme.colors.actionTint, theme.colors.statusIconForeground],
  );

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
        actions={headerActions}
        onBack={handleBack}
        testID="tasks-header"
      />
      <NativeTasksList
        projectId={projectId}
        initialTaskId={initialTaskId}
        createSheetVisible={createOpen}
        onCloseCreateSheet={() => setCreateOpen(false)}
        onDetailClosed={handleDetailClosed}
        showInlineControls={false}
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
