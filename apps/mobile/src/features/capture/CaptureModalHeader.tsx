import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { ArrowUpIcon } from "@solar-icons/react-native/linear/arrow-up";
import { CloseIcon } from "@solar-icons/react-native/linear/close";
import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { NativeGlassSurface } from "../../components/native/index.ts";
import { CAPTURE_TARGETS, type CaptureTarget } from "../../lib/capture-intent.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export const CAPTURE_TARGET_LABEL_KEYS: Readonly<
  Record<
    CaptureTarget,
    "mobile.capture.targetDaily" | "mobile.capture.targetInbox" | "mobile.capture.targetClipUrl"
  >
> = {
  daily: "mobile.capture.targetDaily",
  inbox: "mobile.capture.targetInbox",
  clip: "mobile.capture.targetClipUrl",
};

function resolveNextCaptureTarget(current: CaptureTarget): CaptureTarget {
  const index = CAPTURE_TARGETS.indexOf(current);
  const nextIndex = index >= 0 ? (index + 1) % CAPTURE_TARGETS.length : 0;
  return CAPTURE_TARGETS[nextIndex] ?? "daily";
}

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
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const pressScale = theme.effectiveReducedMotion ? 1 : 0.96;
  const submitCircleRadius = theme.radii.pill === 0 ? 0 : 20;

  return (
    <View
      style={[
        styles.header,
        {
          paddingTop: Math.max(topInset + 8, 14),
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

      <View style={styles.headerCenter}>
        <Pressable
          testID="capture-target-switcher-btn"
          accessibilityRole="button"
          accessibilityLabel={`${t("mobile.capture.targetLabel")}: ${t(CAPTURE_TARGET_LABEL_KEYS[target])}`}
          onPress={() => onSelectTarget(resolveNextCaptureTarget(target))}
          style={({ pressed }) => [
            styles.destPillTouchWrap,
            pressed ? { opacity: 0.82, transform: [{ scale: pressScale }] } : undefined,
          ]}
        >
          <NativeGlassSurface borderRadius={18} interactive style={styles.destPillGlass}>
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.destPillText, { color: theme.colors.foreground }]}
            >
              {t(CAPTURE_TARGET_LABEL_KEYS[target])}
            </Text>
            <AltArrowDownIcon size={14} color={theme.colors.mutedForeground} />
          </NativeGlassSurface>
        </Pressable>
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
    alignItems: "center",
  },
  destPillTouchWrap: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  destPillGlass: {
    height: 36,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  destPillText: {
    fontSize: 14.5,
    lineHeight: 19,
    fontWeight: "600",
  },
  submitCircleBtn: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
});
