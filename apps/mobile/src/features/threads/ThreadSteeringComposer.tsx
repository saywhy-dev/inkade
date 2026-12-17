import type { AdeThreadBinding, AgentSteeringMode } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useSteerThreadBindingMutation } from "@inkade/sdk/react";
import React, { useCallback, useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  MobileButton,
  MobileInput,
  MobileSegmentedControl,
  type MobileSegmentedOption,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface ThreadSteeringComposerProps {
  readonly binding: AdeThreadBinding;
  readonly disabled?: boolean | undefined;
  readonly onUpdated?: ((binding: AdeThreadBinding) => void) | undefined;
}

function buildModeOptions(
  t: ReturnType<typeof useInkadeTranslation>["t"],
): readonly MobileSegmentedOption<AgentSteeringMode>[] {
  return [
    {
      value: "queued",
      label: t("agentControl.steeringQueueMode"),
      testID: "thread-steer-mode-queued",
    },
    {
      value: "interrupt",
      label: t("agentControl.steeringInterruptMode"),
      testID: "thread-steer-mode-interrupt",
    },
  ];
}

/**
 * Native steering composer for a running or waiting ADE thread. Sends a queued or interrupt
 * steering instruction through `useSteerThreadBindingMutation`.
 */
export function ThreadSteeringComposer({
  binding,
  disabled = false,
  onUpdated,
}: ThreadSteeringComposerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const showToast = useAppStore((s) => s.showToast);
  const steerMutation = useSteerThreadBindingMutation();
  const [draft, setDraft] = useState("");
  const [mode, setMode] = useState<AgentSteeringMode>("queued");

  useEffect(() => {
    setDraft("");
    setMode("queued");
  }, [binding.id]);

  const handleSubmit = useCallback(async (): Promise<void> => {
    const text = draft.trim();
    if (text.length === 0 || disabled || steerMutation.isPending) return;
    try {
      const updated = await steerMutation.mutateAsync({
        bindingId: binding.id,
        input: { text, mode },
      });
      setDraft("");
      showToast({ message: t("mobile.threads.steerSuccess"), tone: "success" });
      onUpdated?.(updated);
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  }, [binding.id, disabled, draft, mode, onUpdated, showToast, steerMutation, t]);

  const modeOptions = buildModeOptions(t);

  return (
    <View
      testID="thread-steering-composer"
      style={[styles.composer, { borderColor: theme.colors.hairline }]}
    >
      <Text
        maxFontSizeMultiplier={1.2}
        style={[styles.title, { color: theme.colors.foreground }]}
      >
        {t("mobile.threads.steerTitle")}
      </Text>
      <MobileInput
        testID="thread-steer-input"
        value={draft}
        onChangeText={setDraft}
        multiline
        editable={!disabled}
        placeholder={t("mobile.threads.steerPlaceholder")}
        accessibilityLabel={t("mobile.threads.steerPlaceholder")}
      />
      <View style={styles.controlsRow}>
        <View style={styles.modeControl}>
          <MobileSegmentedControl
            testID="thread-steer-mode"
            options={modeOptions}
            value={mode}
            onChange={setMode}
            variant="underline"
          />
        </View>
        <MobileButton
          testID="thread-steer-submit-btn"
          variant="primary"
          size="md"
          compact
          loading={steerMutation.isPending}
          disabled={disabled || draft.trim().length === 0}
          label={t("mobile.threads.steerSubmit")}
          onPress={() => {
            void handleSubmit();
          }}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  composer: {
    gap: 8,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 14, lineHeight: 19, fontWeight: "600" },
  controlsRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  modeControl: { flex: 1, minWidth: 0 },
});
