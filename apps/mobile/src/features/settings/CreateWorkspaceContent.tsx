import { useInkadeTranslation } from "@inkade/i18n";
import { useCreateWorkspaceMutation } from "@inkade/sdk/react";
import { router } from "expo-router";
import React, { useState } from "react";
import { navigateBackOrFallback } from "../../navigation/mobile-navigation.ts";
import { StyleSheet, Text, View } from "react-native";
import { switchMobileWorkspace } from "../../api/client.ts";
import { MobileButton, MobileCard, MobileInput } from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface CreateWorkspaceContentProps {
  readonly onDone?: () => void;
}

/**
 * Stack sub-screen content for creating an isolated Inkade workspace
 * and switching the mobile session onto it immediately.
 */
export function CreateWorkspaceContent({
  onDone = () => {
    navigateBackOrFallback(router, "/settings/workspace");
  },
}: CreateWorkspaceContentProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [isActivating, setIsActivating] = useState(false);
  const createMutation = useCreateWorkspaceMutation();

  const isBusy = createMutation.isPending || isActivating;

  const handleSubmit = async (): Promise<void> => {
    const cleanName = name.trim();
    const cleanSlug = slug.trim();
    if (!cleanName) {
      setErrorText(t("validation.required"));
      return;
    }
    setErrorText(null);
    setIsActivating(true);
    try {
      const created = await createMutation.mutateAsync({
        name: cleanName,
        ...(cleanSlug ? { slug: cleanSlug } : {}),
      });
      const switched = await switchMobileWorkspace(created.workspace.workspaceId);
      if (!switched) {
        const message = t("mobile.offline.errorLocalizedPrefix", {
          reason: t("common.unknownError"),
        });
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        setErrorText(message);
        showToast({ message, tone: "error" });
        return;
      }
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("dialogs.workspaceCreatedToast"), tone: "success" });
      onDone();
    } catch (error) {
      const message = formatErrorMessage(error, t) || t("dialogs.workspaceCreateFailed");
      setErrorText(message);
      showToast({ message, tone: "error" });
    } finally {
      setIsActivating(false);
    }
  };

  return (
    <View testID="settings-create-workspace-content" style={styles.container}>
      <MobileCard surface="elevated" padding={16} style={styles.formCard}>
        <MobileInput
          testID="settings-create-workspace-name-input"
          label={t("dialogs.workspaceNameLabel")}
          value={name}
          onChangeText={setName}
          placeholder={t("dialogs.workspaceNamePlaceholder")}
          autoCapitalize="words"
          returnKeyType="next"
        />

        <MobileInput
          testID="settings-create-workspace-slug-input"
          label={t("dialogs.workspaceSlugLabel")}
          value={slug}
          onChangeText={setSlug}
          placeholder={t("dialogs.workspaceSlugPlaceholder")}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="done"
          onSubmitEditing={() => void handleSubmit()}
        />

        {errorText ? (
          <Text style={[styles.errorText, { color: theme.colors.destructive }]}>{errorText}</Text>
        ) : null}

        <View style={styles.actions}>
          <MobileButton
            testID="settings-create-workspace-submit-btn"
            variant="primary"
            size="lg"
            minHeight={48}
            disabled={isBusy || name.trim().length === 0}
            loading={isBusy}
            label={t("common.create")}
            onPress={() => void handleSubmit()}
          />
        </View>
      </MobileCard>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 16 },
  formCard: { gap: 16 },
  errorText: { fontSize: 13.5, lineHeight: 18, fontWeight: "500" },
  actions: { paddingTop: 4 },
});
