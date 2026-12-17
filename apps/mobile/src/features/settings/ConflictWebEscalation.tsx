import { useInkadeTranslation } from "@inkade/i18n";
import { GlobalIcon } from "@solar-icons/react-native/linear/global";
import { InfoCircleIcon } from "@solar-icons/react-native/linear/info-circle";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { resolveMobileTouchTarget } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface ConflictWebEscalationProps {
  readonly isOutline: boolean;
  /** Canonical Web main-canvas URL, or `null` when this device has no reachable Web origin. */
  readonly webUrl: string | null;
  readonly onOpenInWeb: (url: string) => void;
}

/**
 * Honest escalation out of a conflict the phone cannot resolve:
 * - Outline conflicts can be neither merged node-by-node nor duplicated on this device, so the
 *   copy never promises a local copy — it names the Web main canvas as the merge surface.
 * - Article conflicts keep their 1-tap local/remote decision, but paragraph-level merge and
 *   save-as-copy live on the Web main canvas, and the offline draft stays preserved.
 * The callout disappears entirely when no Web origin is reachable, instead of showing a dead link.
 */
export function ConflictWebEscalation({
  isOutline,
  webUrl,
  onOpenInWeb,
}: ConflictWebEscalationProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  if (!webUrl) return null;

  const guidanceKey = isOutline
    ? "mobile.settings.conflictOutlineGuidance"
    : "mobile.settings.conflictArticleGuidance";
  const testId = isOutline ? "conflict-guidance-outline" : "conflict-guidance-article";
  const minTouch = resolveMobileTouchTarget(theme);

  return (
    <View
      testID={testId}
      style={[
        styles.callout,
        {
          backgroundColor: theme.colors.warningSubtle,
          borderRadius: theme.radii.control,
        },
      ]}
    >
      <View style={styles.guidanceRow}>
        <InfoCircleIcon size={15} color={theme.colors.warning} />
        <Text style={[styles.guidanceText, { color: theme.colors.foreground }]}>
          {t(guidanceKey)}
        </Text>
      </View>
      <Pressable
        testID="conflict-open-in-web-btn"
        accessibilityRole="button"
        accessibilityLabel={t("mobile.settings.conflictOpenInWeb")}
        onPress={() => onOpenInWeb(webUrl)}
        style={({ pressed }) => [
          styles.openBtn,
          {
            minHeight: minTouch,
            borderColor: theme.colors.surfaceRim,
            borderRadius: theme.radii.control,
            opacity: pressed ? 0.75 : 1,
          },
        ]}
      >
        <GlobalIcon size={14} color={theme.colors.foreground} />
        <Text numberOfLines={1} style={[styles.openBtnText, { color: theme.colors.foreground }]}>
          {t("mobile.settings.conflictOpenInWeb")}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  callout: { padding: 10, gap: 8 },
  guidanceRow: { flexDirection: "row", alignItems: "flex-start", gap: 7 },
  guidanceText: { flex: 1, fontSize: 12.5, lineHeight: 18 },
  openBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 12,
    borderWidth: StyleSheet.hairlineWidth,
    backgroundColor: "transparent",
  },
  openBtnText: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
});
