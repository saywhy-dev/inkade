import { useInkadeTranslation } from "@inkade/i18n";
import { ArrowUpIcon } from "@solar-icons/react-native/linear/arrow-up";
import { CloseIcon } from "@solar-icons/react-native/linear/close";
import React, { useMemo } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MobileSegmentedControl,
  type MobileSegmentedOption,
  NativeGlassSurface,
  resolveMobileHeaderTopPadding,
  useTopSafeAreaConsumed,
} from "../../components/native/index.ts";
import {
  CAPTURE_MORPH_LABEL_KEYS,
  CAPTURE_MORPH_MODES,
  CAPTURE_TARGET_DESCRIPTION_KEYS,
  type CaptureMorphMode,
  type CaptureTarget,
} from "../../lib/capture-intent.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface CaptureModalHeaderProps {
  readonly topInset: number;
  readonly mode: CaptureMorphMode;
  readonly target: CaptureTarget;
  readonly canSave: boolean;
  readonly submitting: boolean;
  readonly onDismiss: () => void;
  readonly onSelectMode: (mode: CaptureMorphMode) => void;
  readonly onSubmit: () => void;
}

export function CaptureModalHeader({
  topInset,
  mode,
  target,
  canSave,
  submitting,
  onDismiss,
  onSelectMode,
  onSubmit,
}: CaptureModalHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const topSafeAreaConsumed = useTopSafeAreaConsumed();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const pressScale = theme.effectiveReducedMotion ? 1 : 0.96;
  const submitCircleRadius = 19;
  const headerTopPadding = resolveMobileHeaderTopPadding({
    includeTopInset: true,
    topSafeAreaConsumed,
    insetTop: topInset,
  });

  const morphOptions = useMemo<readonly MobileSegmentedOption<CaptureMorphMode>[]>(
    () =>
      CAPTURE_MORPH_MODES.map((morphMode) => ({
        value: morphMode,
        label: t(CAPTURE_MORPH_LABEL_KEYS[morphMode]),
        testID: `capture-morph-${morphMode}`,
      })),
    [t],
  );
  const targetDescription = t(CAPTURE_TARGET_DESCRIPTION_KEYS[target]);

  return (
    <View
      style={[
        styles.header,
        {
          paddingTop: headerTopPadding,
          paddingLeft: Math.max(insets.left, 14),
          paddingRight: Math.max(insets.right, 14),
          backgroundColor: theme.colors.canvas,
        },
      ]}
    >
      <Pressable
        testID="capture-cancel-btn"
        accessibilityRole="button"
        accessibilityLabel={t("mobile.common.cancel")}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onDismiss();
        }}
        style={({ pressed }) => [
          styles.topCircleTouchLeft,
          insets.left > 0 ? styles.topCircleTouchInsetLeft : undefined,
          pressed ? { opacity: 0.82, transform: [{ scale: pressScale }] } : undefined,
        ]}
      >
        <NativeGlassSurface borderRadius={19} interactive style={styles.topCircleGlass}>
          <CloseIcon size={18} color={theme.colors.foreground} />
        </NativeGlassSurface>
      </Pressable>

      <View
        accessibilityLabel={t("mobile.capture.targetLabel")}
        accessibilityHint={targetDescription}
        style={styles.headerCenter}
      >
        <MobileSegmentedControl
          variant="pill"
          options={morphOptions}
          value={mode}
          onChange={onSelectMode}
          accessibilityLabel={t("mobile.capture.morphLabel")}
          testID="capture-morph-bar"
        />
      </View>

      <Pressable
        testID="capture-submit-btn"
        accessibilityRole="button"
        accessibilityLabel={
          submitting ? t("mobile.capture.submittingBtn") : t("mobile.capture.submitBtn")
        }
        accessibilityState={{ disabled: !canSave }}
        disabled={!canSave}
        onPress={onSubmit}
        style={({ pressed }) => [
          styles.topCircleTouchRight,
          insets.right > 0 ? styles.topCircleTouchInsetRight : undefined,
          pressed && canSave ? { transform: [{ scale: pressScale }] } : undefined,
        ]}
      >
        {({ pressed }) => (
          <View
            style={[
              styles.submitCircleBtn,
              {
                backgroundColor: canSave ? theme.colors.actionTint : theme.colors.subtleSurface,
                borderColor: canSave ? "transparent" : theme.colors.surfaceRim,
                borderWidth: canSave ? 0 : StyleSheet.hairlineWidth,
                borderRadius: submitCircleRadius,
                opacity: pressed && canSave ? 0.86 : 1,
              },
            ]}
          >
            {submitting ? (
              <ActivityIndicator size="small" color={theme.colors.actionTintOnSolid} />
            ) : (
              <ArrowUpIcon
                size={19}
                color={canSave ? theme.colors.actionTintOnSolid : theme.colors.mutedForeground}
              />
            )}
          </View>
        )}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 8,
    gap: 10,
  },
  topCircleTouchLeft: {
    width: 48,
    height: 48,
    marginLeft: -4,
    alignItems: "center",
    justifyContent: "center",
  },
  topCircleTouchInsetLeft: {
    marginLeft: 0,
  },
  topCircleTouchRight: {
    width: 48,
    height: 48,
    marginRight: -4,
    alignItems: "center",
    justifyContent: "center",
  },
  topCircleTouchInsetRight: {
    marginRight: 0,
  },
  topCircleGlass: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
  },
  headerCenter: {
    flex: 1,
    minWidth: 0,
  },
  submitCircleBtn: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
  },
});
