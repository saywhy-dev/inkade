import { resolveActionSafetyPolicy, type ActionSafetyPolicyId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { formatErrorMessage } from "../../lib/errors.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { MOBILE_NATIVE_I18N_KEYS } from "./i18n-keys.ts";
import { MobileBottomSheet } from "./MobileBottomSheet.tsx";
import { MobileButton } from "./MobileButton.tsx";

export type ConfirmActionSheetTone = "default" | "warning" | "destructive";

export interface ConfirmActionSheetProps {
  readonly visible: boolean;
  readonly title: string;
  readonly description?: string | undefined;
  readonly policyId?: ActionSafetyPolicyId | undefined;
  readonly tone?: ConfirmActionSheetTone | undefined;
  readonly confirmLabel?: string | undefined;
  readonly cancelLabel?: string | undefined;
  readonly loading?: boolean | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly testID?: string | undefined;
  readonly confirmTestID?: string | undefined;
  readonly cancelTestID?: string | undefined;
  readonly onConfirm: () => void | Promise<void>;
  readonly onClose: () => void;
  readonly onDismissed?: (() => void) | undefined;
}

function resolveConfirmTone(
  explicitTone: ConfirmActionSheetTone | undefined,
  policyId: ActionSafetyPolicyId | undefined,
): ConfirmActionSheetTone {
  if (explicitTone) return explicitTone;
  if (!policyId) return "default";
  const policy = resolveActionSafetyPolicy(policyId);
  if (policy.destructive) return "destructive";
  if (policy.level === "confirm_sheet") return "warning";
  return "default";
}

/**
 * Shared single-layer confirmation bottom sheet backed by `@inkade/core`
 * `ActionSafetyPolicy` semantics.
 */
export function ConfirmActionSheet({
  visible,
  title,
  description,
  policyId,
  tone,
  confirmLabel,
  cancelLabel,
  loading = false,
  errorMessage,
  testID,
  confirmTestID,
  cancelTestID,
  onConfirm,
  onClose,
  onDismissed,
}: ConfirmActionSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [internalError, setInternalError] = useState<string | null>(null);
  const resolvedTone = resolveConfirmTone(tone, policyId);
  const confirmVariant = resolvedTone === "destructive" ? "destructive" : "primary";
  const resolvedError = errorMessage ?? internalError;

  useEffect(() => {
    if (!visible) {
      setInternalError(null);
    }
  }, [visible]);

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={loading ? () => undefined : onClose}
      onDismissed={onDismissed}
      detent="compact"
      scrollable
      dismissOnBackdropPress={!loading}
      title={title}
      testID={testID}
      footer={
        <View style={styles.actions}>
          <MobileButton
            testID={confirmTestID}
            variant={confirmVariant}
            size="lg"
            fullWidth
            loading={loading}
            label={confirmLabel ?? t("common.confirm")}
            onPress={() => {
              setInternalError(null);
              void Promise.resolve(onConfirm()).catch((err: unknown) => {
                const fallback = formatErrorMessage(err, t, "common.unknownError");
                setInternalError(fallback);
                useAppStore.getState().showToast({ message: fallback, tone: "error" });
              });
            }}
          />
          <MobileButton
            testID={cancelTestID}
            variant="secondary"
            size="md"
            fullWidth
            disabled={loading}
            label={cancelLabel ?? t(MOBILE_NATIVE_I18N_KEYS.common.cancel)}
            onPress={onClose}
          />
        </View>
      }
    >
      {description || resolvedError ? (
        <View style={styles.body}>
          {description ? (
            <Text
              maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
              style={[
                styles.description,
                {
                  color: theme.colors.mutedForeground,
                  fontSize: theme.typography.bodySecondary.fontSize,
                  lineHeight: theme.typography.bodySecondary.lineHeight,
                },
              ]}
            >
              {description}
            </Text>
          ) : null}

          {resolvedError ? (
            <View
              testID="confirm-action-error"
              style={[
                styles.errorBox,
                {
                  backgroundColor: theme.colors.destructiveSubtle,
                  borderRadius: theme.radii.control,
                },
              ]}
            >
              <Text
                accessibilityLiveRegion="polite"
                maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
                style={[styles.errorText, { color: theme.colors.destructive }]}
              >
                {resolvedError}
              </Text>
            </View>
          ) : null}
        </View>
      ) : (
        <View />
      )}
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    gap: 14,
  },
  description: {
    fontSize: 14.5,
    lineHeight: 20,
  },
  errorBox: {
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  errorText: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "500",
  },
  actions: {
    gap: 8,
  },
});
