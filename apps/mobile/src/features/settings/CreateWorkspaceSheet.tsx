import type { WorkspaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCreateWorkspaceMutation } from "@inkade/sdk/react";
import React, { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { MobileActionButton } from "../../components/MobileShellPrimitives.tsx";
import { MobileBottomSheet } from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface CreateWorkspaceSheetProps {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly onCreatedAndActivate: (workspaceId: WorkspaceId, workspaceName: string) => Promise<void>;
}

/**
 * 2026 Liquid Craft bottom sheet for creating a new isolated Inkade workspace
 * and switching the mobile session onto it immediately.
 */
export function CreateWorkspaceSheet({
  visible,
  onClose,
  onCreatedAndActivate,
}: CreateWorkspaceSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);
  const createMutation = useCreateWorkspaceMutation();

  const resetAndClose = (): void => {
    setName("");
    setSlug("");
    setErrorText(null);
    onClose();
  };

  const handleSubmit = async (): Promise<void> => {
    const cleanName = name.trim();
    const cleanSlug = slug.trim();
    if (!cleanName) {
      setErrorText(t("validation.required"));
      return;
    }
    setErrorText(null);
    try {
      const created = await createMutation.mutateAsync({
        name: cleanName,
        ...(cleanSlug ? { slug: cleanSlug } : {}),
      });
      await onCreatedAndActivate(created.workspace.workspaceId, created.workspace.name);
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("dialogs.workspaceCreatedToast"), tone: "success" });
      resetAndClose();
    } catch (error) {
      const message = formatErrorMessage(error, t) || t("dialogs.workspaceCreateFailed");
      setErrorText(message);
      showToast({ message, tone: "error" });
    }
  };

  const inputStyle = [
    styles.input,
    {
      color: theme.colors.foreground,
      backgroundColor: theme.colors.subtleSurface,
      borderColor: theme.colors.surfaceRim,
      borderRadius: theme.radii.control,
    },
  ];

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={resetAndClose}
      detent="half"
      testID="settings-create-workspace-sheet"
      title={t("dialogs.createWorkspaceTitle")}
      subtitle={t("dialogs.createWorkspaceDesc")}
    >
      <View style={styles.form}>
        <View style={styles.field}>
          <Text style={[styles.label, { color: theme.colors.foreground }]}>
            {t("dialogs.workspaceNameLabel")}
          </Text>
          <TextInput
            testID="settings-create-workspace-name-input"
            value={name}
            onChangeText={setName}
            placeholder={t("dialogs.workspaceNamePlaceholder")}
            placeholderTextColor={theme.colors.mutedForeground}
            cursorColor={theme.colors.actionTint}
            autoCapitalize="words"
            returnKeyType="next"
            style={inputStyle}
          />
        </View>

        <View style={styles.field}>
          <Text style={[styles.label, { color: theme.colors.foreground }]}>
            {t("dialogs.workspaceSlugLabel")}
          </Text>
          <TextInput
            testID="settings-create-workspace-slug-input"
            value={slug}
            onChangeText={setSlug}
            placeholder={t("dialogs.workspaceSlugPlaceholder")}
            placeholderTextColor={theme.colors.mutedForeground}
            cursorColor={theme.colors.actionTint}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            onSubmitEditing={() => void handleSubmit()}
            style={inputStyle}
          />
        </View>

        {errorText ? (
          <Text style={[styles.errorText, { color: theme.colors.destructive }]}>{errorText}</Text>
        ) : null}

        <View style={styles.actions}>
          <MobileActionButton
            variant="primary"
            minHeight={48}
            disabled={createMutation.isPending || name.trim().length === 0}
            loading={createMutation.isPending}
            label={t("common.create")}
            onPress={() => void handleSubmit()}
          />
        </View>
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  form: { gap: 16, paddingBottom: 16 },
  field: { gap: 6 },
  label: { fontSize: 14, lineHeight: 19, fontWeight: "600" },
  input: {
    minHeight: 46,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15.5,
    lineHeight: 20,
  },
  errorText: { fontSize: 13.5, lineHeight: 18, fontWeight: "500" },
  actions: { paddingTop: 4 },
});
