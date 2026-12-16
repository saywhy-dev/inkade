import { asEntityCommentId, asProjectId, asTaskId, type EntityCommentId, type TaskId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AddIcon } from "@solar-icons/react-native/linear/add";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileHeader,
  type MobileHeaderAction,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useRequireMobileConnection } from "../../shell/useRequireMobileConnection.tsx";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { MobileAgendaView } from "./agenda/MobileAgendaView.tsx";
import {
  MobileTasksViewSwitch,
  type MobileTasksViewMode,
} from "./MobileTasksViewSwitch.tsx";
import { NativeTasksList } from "./NativeTasksList.tsx";

function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

/**
 * Primary Tasks tab screen: root-style header with unified [search, settings]
 * slots and a single-row control band pairing view switch with compact actions.
 */
export function MobileTasksTabScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const connectionGate = useRequireMobileConnection();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const params = useLocalSearchParams<{
    readonly projectId?: string | string[];
    readonly taskId?: string | string[];
    readonly commentId?: string | string[];
  }>();
  const [createOpen, setCreateOpen] = useState(false);
  const [viewMode, setViewMode] = useState<MobileTasksViewMode>("list");
  const [agendaDetailTaskId, setAgendaDetailTaskId] = useState<TaskId | null>(null);

  const projectId = useMemo(() => {
    const raw = firstParam(params.projectId)?.trim();
    return raw ? asProjectId(raw) : null;
  }, [params.projectId]);
  const initialTaskId = useMemo(() => {
    const raw = firstParam(params.taskId)?.trim();
    return raw ? asTaskId(raw) : null;
  }, [params.taskId]);
  const initialCommentId = useMemo<EntityCommentId | null>(() => {
    const raw = firstParam(params.commentId)?.trim();
    return raw ? asEntityCommentId(raw) : null;
  }, [params.commentId]);

  useEffect(() => {
    if (initialTaskId || initialCommentId) {
      setViewMode("list");
    }
  }, [initialCommentId, initialTaskId]);

  const handleDetailClosed = useCallback(() => {
    setAgendaDetailTaskId(null);
    router.setParams({ taskId: undefined, commentId: undefined });
  }, []);

  const handleOpenAgendaTask = useCallback((taskId: TaskId) => {
    setAgendaDetailTaskId(taskId);
    setViewMode("list");
  }, []);

  const headerActions = useMemo<readonly MobileHeaderAction[]>(
    () => [
      {
        key: "search",
        icon: <MagnifierIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.search.title"),
        testID: "tasks-search-btn",
        onPress: () => router.push("/search"),
      },
      {
        key: "settings",
        icon: <SettingsIcon size={21} color={theme.colors.statusIconForeground} />,
        accessibilityLabel: t("mobile.settings.title"),
        testID: "tasks-settings-btn",
        onPress: () => router.push("/settings"),
      },
    ],
    [t, theme.colors.statusIconForeground],
  );

  const sharpRadii = theme.radii.pill === 0;

  if (connectionGate) return connectionGate;

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.canvas }]}>
      <MobileHeader
        variant="root"
        title={t("mobile.tabs.tasks")}
        actions={headerActions}
        testID="tasks-header"
      />
      <MobileTasksViewSwitch
        value={viewMode}
        onChange={setViewMode}
        trailing={
          <>
            <Pressable
              testID="tasks-open-projects-btn"
              accessibilityRole="button"
              accessibilityLabel={t("projects.title")}
              hitSlop={6}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                router.push("/(tabs)/library?view=projects");
              }}
              style={({ pressed }) => [
                styles.iconBtn,
                {
                  backgroundColor: theme.colors.subtleSurface,
                  borderColor: theme.colors.surfaceRim,
                  borderRadius: sharpRadii ? 0 : 17,
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
            >
              <FolderIcon size={17} color={theme.colors.statusIconForeground} />
            </Pressable>
            <Pressable
              testID="tasks-create-btn"
              accessibilityRole="button"
              accessibilityLabel={t("mobile.tasks.newTask")}
              hitSlop={4}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                setCreateOpen(true);
              }}
              style={({ pressed }) => [
                styles.createBtn,
                {
                  backgroundColor: theme.colors.actionTint,
                  borderRadius: sharpRadii ? 0 : 17,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <AddIcon size={15} color={theme.colors.actionTintOnSolid} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.15}
                style={[styles.createLabel, { color: theme.colors.actionTintOnSolid }]}
              >
                {t("mobile.tasks.newTask")}
              </Text>
            </Pressable>
          </>
        }
      />
      {viewMode === "agenda" ? (
        <MobileAgendaView
          projectId={projectId}
          createSheetVisible={createOpen}
          onCloseCreateSheet={() => setCreateOpen(false)}
          onOpenTaskDetail={handleOpenAgendaTask}
        />
      ) : (
        <NativeTasksList
          projectId={projectId}
          initialTaskId={agendaDetailTaskId ?? initialTaskId}
          initialCommentId={agendaDetailTaskId ? null : initialCommentId}
          createSheetVisible={createOpen}
          onCloseCreateSheet={() => setCreateOpen(false)}
          onDetailClosed={handleDetailClosed}
          showInlineControls={false}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  iconBtn: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
  createBtn: {
    height: 34,
    paddingHorizontal: 11,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  createLabel: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
});
