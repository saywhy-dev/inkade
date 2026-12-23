import { useInkadeTranslation } from "@inkade/i18n";
import { useCreateWorkspaceMutation } from "@inkade/client-runtime";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { switchMobileWorkspace } from "../../api/client.ts";
import { MobileButton, MobileCard, MobileInput } from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useMobileBackAction } from "../../navigation/mobile-navigation.ts";
import { guardLocalOnlyCapability } from "../../shell/local-only-capability-ui.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

/**
 * Stack sub-screen content for creating an isolated Inkade workspace
 * and switching the mobile session onto it immediately.
 * Clarifies that workspaces are isolated libraries (not folders/spaces), preserves
 * user input on validation failure, and requires a connected server before creating.
 */
export function CreateWorkspaceContent(): React.ReactElement {
  const router = useRouter();
  const navigateBack = useMobileBackAction("/settings/workspace");
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const sessionMode = useAppStore((s) => s.sessionMode);
  const isLocalOnly = sessionMode === "local_only";
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [isActivating, setIsActivating] = useState(false);
  const createMutation = useCreateWorkspaceMutation();

  const isBusy = createMutation.isPending || isActivating;

  const handleSubmit = async (): Promise<void> => {
    if (
      !guardLocalOnlyCapability("workspace_switch", {
        t,
        onOpenConnect: () => router.push("/connect"),
      })
    ) {
      setErrorText(t("mobile.settings.createWorkspaceLocalOnlyNotice"));
      return;
    }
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
      navigateBack();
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
      {isLocalOnly ? (
        <MobileCard
          testID="settings-create-workspace-local-only-banner"
          surface="elevated"
          padding={14}
          style={styles.localOnlyCard}
        >
          <Text style={[styles.hintText, { color: theme.colors.foreground }]}>
            {t("mobile.settings.createWorkspaceLocalOnlyNotice")}
          </Text>
          <MobileButton
            testID="settings-create-workspace-connect-btn"
            variant="primary"
            size="md"
            label={t("mobile.settings.connectSyncBtn")}
            onPress={() => router.push("/connect")}
          />
        </MobileCard>
      ) : null}

      <MobileCard surface="elevated" padding={16} style={styles.formCard}>
        <Text
          testID="settings-create-workspace-space-hint"
          style={[styles.hintText, { color: theme.colors.mutedForeground }]}
        >
          {t("mobile.settings.createWorkspaceSpaceHint")}
        </Text>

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
          <Text
            testID="settings-create-workspace-error"
            style={[styles.errorText, { color: theme.colors.destructive }]}
          >
            {errorText}
          </Text>
        ) : null}

        <View style={styles.actions}>
          <MobileButton
            testID="settings-create-workspace-submit-btn"
            variant="primary"
            size="lg"
            minHeight={48}
            disabled={isLocalOnly || isBusy || name.trim().length === 0}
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
  localOnlyCard: { gap: 10 },
  formCard: { gap: 16 },
  hintText: { fontSize: 13.5, lineHeight: 19 },
  errorText: { fontSize: 13.5, lineHeight: 18, fontWeight: "500" },
  actions: { paddingTop: 4 },
});
