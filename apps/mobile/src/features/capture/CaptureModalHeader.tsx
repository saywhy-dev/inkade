import { useInkadeTranslation } from "@inkade/i18n";
import { ArrowUpIcon } from "@solar-icons/react-native/linear/arrow-up";
import { CloseIcon } from "@solar-icons/react-native/linear/close";
import React, { useMemo } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import {
  MobileSegmentedControl,
  type MobileSegmentedOption,
  NativeGlassSurface,
  resolveMobileHeaderTopPadding,
  useTopSafeAreaConsumed,
} from "../../components/native/index.ts";
import type { CaptureTarget } from "../../lib/capture-intent.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

const CAPTURE_TARGET_DESCRIPTION_KEYS: Readonly<
  Record<
    CaptureTarget,
    "mobile.capture.targetDaily" | "mobile.capture.targetInbox" | "mobile.capture.targetClipUrl"
  >
> = {
  daily: "mobile.capture.targetDaily",
  inbox: "mobile.capture.targetInbox",
  clip: "mobile.capture.targetClipUrl",
};

export interface CaptureModalHeaderProps {
  readonly topInset: number;
  readonly target: CaptureTarget;
  readonly canSave: boolean;
  readonly submitting: boolean;
  readonly onDismiss: () => void;
  readonly onSelectTarget: (target: CaptureTarget) => void;
  readonly onSubmit: () => void;
}

export function CaptureModalHeader({
  topInset,
  target,
  canSave,
  submitting,
  onDismiss,
  onSelectTarget,
  onSubmit,
}: CaptureModalHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const topSafeAreaConsumed = useTopSafeAreaConsumed();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const pressScale = theme.effectiveReducedMotion ? 1 : 0.96;
  const submitCircleRadius = theme.radii.pill === 0 ? 0 : 20;
  const headerTopPadding = resolveMobileHeaderTopPadding({
    includeTopInset: true,
    topSafeAreaConsumed,
    insetTop: topInset,
  });

  const targetOptions = useMemo<readonly MobileSegmentedOption<CaptureTarget>[]>(
    () => [
      {
        value: "daily",
        label: t("mobile.capture.targetDailySegment"),
        testID: "capture-target-daily",
      },
      {
        value: "inbox",
        label: t("mobile.capture.targetInboxSegment"),
        testID: "capture-target-inbox",
      },
      {
        value: "clip",
        label: t("mobile.capture.targetClipSegment"),
        testID: "capture-target-clip",
      },
    ],
    [t],
  );

  const activeTargetDescription = t(CAPTURE_TARGET_DESCRIPTION_KEYS[target]);

  return (
    <View
      style={[
        styles.header,
        {
          paddingTop: headerTopPadding,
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
          pressed ? { opacity: 0.82, transform: [{ scale: pressScale }] } : undefined,
        ]}
      >
        <NativeGlassSurface borderRadius={20} interactive style={styles.topCircleGlass}>
          <CloseIcon size={18} color={theme.colors.foreground} />
        </NativeGlassSurface>
      </Pressable>

      <View accessibilityLabel={t("mobile.capture.targetLabel")} style={styles.headerCenter}>
        <MobileSegmentedControl
          variant="pill"
          options={targetOptions}
          value={target}
          onChange={onSelectTarget}
          accessibilityLabel={`${t("mobile.capture.targetSwitcherAria")} — ${activeTargetDescription}`}
          testID="capture-target-segmented"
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
    paddingHorizontal: 14,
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
  topCircleTouchRight: {
    width: 48,
    height: 48,
    marginRight: -4,
    alignItems: "center",
    justifyContent: "center",
  },
  topCircleGlass: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  headerCenter: {
    flex: 1,
    minWidth: 0,
  },
  submitCircleBtn: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
});
