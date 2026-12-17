import {
  dailyDateSchema,
  projectKeyPrefixSchema,
  type ProjectRecord,
  type ProjectStatus,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useLocalFirstProjectMutations } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React, { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import {
  ConfirmActionSheet,
  MobileBottomSheet,
  MobileButton,
  MobileChip,
  MobileInput,
  SpacePickerChips,
} from "../../components/native/index.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { SPACE_COLOR_HEX } from "../../theme/tokens.ts";
import {
  deriveProjectKeyPrefix,
  PROJECT_STATUS_LIST,
  resolveProjectStatusLabelKey,
} from "./project-helpers.ts";

export interface ProjectFormSheetProps {
  readonly visible: boolean;
  readonly mode: "create" | "edit";
  readonly project?: ProjectRecord | undefined;
  readonly spaces: readonly Space[];
  readonly defaultSpaceId?: SpaceId | undefined;
  readonly onClose: () => void;
  readonly onCreated?: ((project: ProjectRecord) => void) | undefined;
  readonly onUpdated?: ((project: ProjectRecord) => void) | undefined;
  readonly onDeleted?: (() => void) | undefined;
}

const COLOR_KEYS = Object.keys(SPACE_COLOR_HEX);

export function ProjectFormSheet({
  visible,
  mode,
  project,
  spaces,
  defaultSpaceId,
  onClose,
  onCreated,
  onUpdated,
  onDeleted,
}: ProjectFormSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const queryClient = useQueryClient();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const projectMutations = useLocalFirstProjectMutations();

  const [name, setName] = useState("");
  const [keyPrefix, setKeyPrefix] = useState("PRJ");
  const [keyTouched, setKeyTouched] = useState(false);
  const [spaceId, setSpaceId] = useState<SpaceId | undefined>(defaultSpaceId ?? spaces[0]?.id);
  const [status, setStatus] = useState<ProjectStatus>("planned");
  const [color, setColor] = useState("indigo");
  const [summary, setSummary] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [targetDateError, setTargetDateError] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setErrorText(null);
    setTargetDateError(null);
    setDeleteConfirmOpen(false);
    if (mode === "edit" && project) {
      setName(project.name);
      setKeyPrefix(project.keyPrefix);
      setKeyTouched(true);
      setSpaceId(project.spaceId);
      setStatus(project.status);
      setColor(project.color || "indigo");
      setSummary(project.summary);
      setTargetDate(project.targetDate ?? "");
    } else {
      setName("");
      setKeyPrefix("PRJ");
      setKeyTouched(false);
      setSpaceId(defaultSpaceId ?? spaces[0]?.id);
      setStatus("planned");
      setColor("indigo");
      setSummary("");
      setTargetDate("");
    }
  }, [defaultSpaceId, mode, project, spaces, visible]);

  const busy =
    projectMutations.create.isPending ||
    projectMutations.update.isPending ||
    projectMutations.remove.isPending;

  const handleSubmit = async (): Promise<void> => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorText(t("mobile.projects.nameRequired"));
      return;
    }
    const trimmedTargetDate = targetDate.trim();
    if (trimmedTargetDate && !dailyDateSchema.safeParse(trimmedTargetDate).success) {
      setTargetDateError(t("daily.invalidDateTitle", { date: trimmedTargetDate }));
      return;
    }
    setTargetDateError(null);

    if (mode === "create") {
      const normalizedPrefix = keyPrefix.trim().toUpperCase();
      if (keyTouched && !projectKeyPrefixSchema.safeParse(normalizedPrefix).success) {
        setErrorText(t("projects.keyPrefixInvalid"));
        return;
      }
      const targetSpaceId = spaceId ?? spaces[0]?.id;
      if (!targetSpaceId) {
        setErrorText(t("validation.required"));
        return;
      }
      setErrorText(null);
      try {
        const res = await projectMutations.create.mutateAsync({
          input: {
            spaceId: targetSpaceId,
            name: trimmedName,
            ...(keyTouched ? { keyPrefix: normalizedPrefix } : {}),
            status,
            color,
            summary: summary.trim(),
            targetDate: trimmedTargetDate || null,
          },
        });
        await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.projectsPrefix() });
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("mobile.projects.createdToast"), tone: "success", haptic: "none" });
        onClose();
        if (res.project) onCreated?.(res.project);
      } catch {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: t("mobile.projects.createFailed"), tone: "error" });
      }
      return;
    }

    if (!project) return;
    setErrorText(null);
    try {
      const res = await projectMutations.update.mutateAsync({
        projectId: project.id,
        baseVersion: project.version,
        patch: {
          name: trimmedName,
          status,
          color,
          summary: summary.trim(),
          targetDate: trimmedTargetDate || null,
        },
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.projectsPrefix() }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.project(project.id) }),
      ]);
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("mobile.projects.updatedToast"), tone: "success", haptic: "none" });
      onClose();
      if (res.project) onUpdated?.(res.project);
    } catch {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: t("mobile.projects.updateFailed"), tone: "error" });
    }
  };

  const handleConfirmDelete = async (): Promise<void> => {
    if (!project) return;
    try {
      await projectMutations.remove.mutateAsync(project.id);
      await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.projectsPrefix() });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("projects.deletedToast"), tone: "success", haptic: "none" });
      setDeleteConfirmOpen(false);
      onClose();
      onDeleted?.();
    } catch {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: t("projects.deleteFailed"), tone: "error" });
    }
  };

  return (
    <>
      <MobileBottomSheet
        visible={visible && !deleteConfirmOpen}
        onClose={onClose}
        detent="tall"
        title={mode === "edit" ? t("mobile.projects.editTitle") : t("mobile.projects.createTitle")}
        testID="project-form-sheet"
        footer={
          <View style={styles.footerStack}>
            <MobileButton
              testID="project-form-submit-btn"
              variant="primary"
              size="lg"
              fullWidth
              loading={busy}
              label={mode === "edit" ? t("mobile.projects.saveBtn") : t("mobile.projects.createBtn")}
              onPress={() => void handleSubmit()}
            />
            {mode === "edit" && project ? (
              <MobileButton
                testID="project-form-delete-btn"
                variant="destructive"
                size="md"
                fullWidth
                disabled={busy}
                icon={<TrashBinMinimalisticIcon size={16} color={theme.colors.destructive} />}
                label={t("projects.deleteAction")}
                onPress={() => setDeleteConfirmOpen(true)}
              />
            ) : null}
          </View>
        }
      >
        <View style={styles.formBody}>
          <MobileInput
            testID="project-form-name-input"
            label={t("mobile.projects.nameLabel")}
            placeholder={t("mobile.projects.namePlaceholder")}
            value={name}
            error={errorText}
            onChangeText={(next) => {
              setName(next);
              if (mode === "create" && !keyTouched) {
                setKeyPrefix(deriveProjectKeyPrefix(next));
              }
              if (errorText) setErrorText(null);
            }}
          />

          {mode === "create" ? (
            <MobileInput
              testID="project-form-prefix-input"
              label={t("mobile.projects.keyPrefixLabel")}
              value={keyPrefix}
              maxLength={8}
              autoCapitalize="characters"
              onChangeText={(next) => {
                setKeyTouched(true);
                setKeyPrefix(next.toUpperCase());
              }}
            />
          ) : null}

          {mode === "create" && spaces.length > 0 ? (
            <SpacePickerChips
              spaces={spaces}
              selectedSpaceId={spaceId}
              onSelect={setSpaceId}
            />
          ) : null}

          <View style={styles.fieldGroup}>
            <Text style={[styles.fieldLabel, { color: theme.colors.foreground }]}>
              {t("mobile.projects.statusLabel")}
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipsRow}
            >
              {PROJECT_STATUS_LIST.map((item) => (
                <MobileChip
                  key={item}
                  testID={`project-form-status-${item}`}
                  label={t(resolveProjectStatusLabelKey(item))}
                  selected={status === item}
                  onPress={() => setStatus(item)}
                />
              ))}
            </ScrollView>
          </View>

          <View style={styles.fieldGroup}>
            <Text style={[styles.fieldLabel, { color: theme.colors.foreground }]}>
              {t("projects.colorLabel")}
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipsRow}
            >
              {COLOR_KEYS.map((colorKey) => (
                <MobileChip
                  key={colorKey}
                  testID={`project-form-color-${colorKey}`}
                  label={colorKey}
                  dotColor={SPACE_COLOR_HEX[colorKey]}
                  selected={color === colorKey}
                  onPress={() => setColor(colorKey)}
                />
              ))}
            </ScrollView>
          </View>

          <MobileInput
            testID="project-form-target-date-input"
            label={t("mobile.projects.targetDateLabel")}
            placeholder={t("mobile.projects.targetDateLabel")}
            value={targetDate}
            error={targetDateError}
            onChangeText={(next) => {
              setTargetDate(next);
              if (targetDateError) setTargetDateError(null);
            }}
          />

          <MobileInput
            testID="project-form-summary-input"
            label={t("mobile.projects.summaryLabel")}
            placeholder={t("mobile.projects.summaryPlaceholder")}
            value={summary}
            multiline
            numberOfLines={3}
            onChangeText={setSummary}
          />
        </View>
      </MobileBottomSheet>

      {project ? (
        <ConfirmActionSheet
          visible={deleteConfirmOpen}
          testID="project-delete-confirm-sheet"
          confirmTestID="project-delete-confirm-btn"
          cancelTestID="project-delete-cancel-btn"
          tone="destructive"
          title={t("projects.deleteConfirmTitle")}
          description={t("projects.deleteConfirmDesc", { name: project.name })}
          confirmLabel={t("projects.deleteAction")}
          loading={projectMutations.remove.isPending}
          onConfirm={handleConfirmDelete}
          onClose={() => setDeleteConfirmOpen(false)}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  formBody: {
    gap: 14,
    paddingBottom: 16,
  },
  fieldGroup: {
    gap: 8,
  },
  fieldLabel: {
    fontSize: 13.5,
    lineHeight: 19,
    fontWeight: "600",
  },
  chipsRow: {
    flexDirection: "row",
    gap: 8,
  },
  footerStack: {
    gap: 8,
  },
});
