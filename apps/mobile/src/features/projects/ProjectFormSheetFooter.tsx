import type { ProjectRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React from "react";
import { StyleSheet, View } from "react-native";
import { MobileButton } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface ProjectFormSheetFooterProps {
  readonly mode: "create" | "edit";
  readonly project?: ProjectRecord | undefined;
  readonly busy: boolean;
  readonly canWrite: boolean;
  readonly allowHardDelete: boolean;
  readonly onPressSubmit: () => void;
  readonly onPressArchiveOrUnarchive: () => void;
  readonly onPressDelete: () => void;
}

export function ProjectFormSheetFooter({
  mode,
  project,
  busy,
  canWrite,
  allowHardDelete,
  onPressSubmit,
  onPressArchiveOrUnarchive,
  onPressDelete,
}: ProjectFormSheetFooterProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <View style={styles.footerStack}>
      <MobileButton
        testID="project-form-submit-btn"
        variant="primary"
        size="lg"
        fullWidth
        loading={busy}
        disabled={!canWrite}
        label={mode === "edit" ? t("mobile.projects.saveBtn") : t("mobile.projects.createBtn")}
        onPress={onPressSubmit}
      />
      {mode === "edit" && project && canWrite ? (
        <MobileButton
          testID="project-form-archive-btn"
          variant="outline"
          size="md"
          fullWidth
          disabled={busy}
          label={
            project.archivedAt === null
              ? t("projects.archiveAction")
              : t("projects.unarchiveAction")
          }
          onPress={onPressArchiveOrUnarchive}
        />
      ) : null}
      {allowHardDelete ? (
        <View style={[styles.destructiveWrap, { borderTopColor: theme.colors.hairline }]}>
          <MobileButton
            testID="project-form-delete-btn"
            variant="destructive"
            size="md"
            fullWidth
            disabled={busy}
            icon={<TrashBinMinimalisticIcon size={16} color={theme.colors.destructive} />}
            label={t("projects.deleteAction")}
            onPress={onPressDelete}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  footerStack: {
    gap: 8,
  },
  destructiveWrap: {
    marginTop: 4,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
