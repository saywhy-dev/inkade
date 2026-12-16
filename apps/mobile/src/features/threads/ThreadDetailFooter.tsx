import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface ThreadDetailFooterProps {
  readonly mode: "pending" | "decided";
  readonly submittingAction: "approved" | "denied" | "undo" | null;
  readonly isReadOnlyScope: boolean;
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly onUndoApproval: () => void;
}

function DecidedApprovalFooter({
  submittingUndo,
  disabled,
  ctaRadius,
  pressScale,
  onUndoApproval,
}: {
  readonly submittingUndo: boolean;
  readonly disabled: boolean;
  readonly ctaRadius: number;
  readonly pressScale: number;
  readonly onUndoApproval: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <View style={styles.approvalActionsRow}>
      <Pressable
        testID="thread-undo-approval-btn"
        accessibilityRole="button"
        accessibilityLabel={t("agentControl.undoDecision")}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onUndoApproval}
        style={({ pressed }) => [
          styles.approvalActionBtn,
          {
            backgroundColor: theme.colors.subtleSurface,
            borderRadius: ctaRadius,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: theme.colors.surfaceRim,
            opacity: disabled ? 0.5 : 1,
            transform: [{ scale: pressed && !disabled ? pressScale : 1 }],
          },
        ]}
      >
        {submittingUndo ? (
          <ActivityIndicator size="small" color={theme.colors.foreground} />
        ) : (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={[styles.approvalActionText, { color: theme.colors.foreground }]}
          >
            {t("agentControl.undoDecision")}
          </Text>
        )}
      </Pressable>
    </View>
  );
}

export function ThreadDetailFooter({
  mode,
  submittingAction,
  isReadOnlyScope,
  onApprove,
  onReject,
  onUndoApproval,
}: ThreadDetailFooterProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isBusy = submittingAction !== null;
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;
  const ctaRadius = theme.radii.pill === 0 ? 0 : 16;

  if (mode === "decided") {
    return (
      <DecidedApprovalFooter
        submittingUndo={submittingAction === "undo"}
        disabled={isBusy || isReadOnlyScope}
        ctaRadius={ctaRadius}
        pressScale={pressScale}
        onUndoApproval={onUndoApproval}
      />
    );
  }

  return (
    <View style={styles.approvalActionsRow}>
      <Pressable
        testID="thread-reject-approval-btn"
        accessibilityRole="button"
        accessibilityLabel={t("mobile.threads.rejectApproval")}
        accessibilityState={{ disabled: isBusy }}
        disabled={isBusy}
        onPress={onReject}
        style={({ pressed }) => [
          styles.approvalActionBtn,
          {
            backgroundColor: theme.colors.destructiveSubtle,
            borderRadius: ctaRadius,
            opacity: isBusy ? 0.5 : 1,
            transform: [{ scale: pressed && !isBusy ? pressScale : 1 }],
          },
        ]}
      >
        {submittingAction === "denied" ? (
          <ActivityIndicator size="small" color={theme.colors.destructive} />
        ) : (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={[styles.approvalActionText, { color: theme.colors.destructive }]}
          >
            {t("mobile.threads.rejectApproval")}
          </Text>
        )}
      </Pressable>

      <Pressable
        testID="thread-approve-apply-btn"
        accessibilityRole="button"
        accessibilityLabel={t("mobile.threads.approveAndApply")}
        accessibilityState={{ disabled: isBusy || isReadOnlyScope }}
        disabled={isBusy || isReadOnlyScope}
        onPress={onApprove}
        style={({ pressed }) => {
          const approveDisabled = isBusy || isReadOnlyScope;
          let opacity = 1;
          if (isReadOnlyScope) opacity = 0.45;
          else if (isBusy) opacity = 0.72;
          return [
            styles.approvalActionBtn,
            {
              backgroundColor: isReadOnlyScope ? theme.colors.subtleSurface : theme.colors.actionTint,
              borderRadius: ctaRadius,
              opacity,
              transform: [{ scale: pressed && !approveDisabled ? pressScale : 1 }],
            },
          ];
        }}
      >
        {submittingAction === "approved" ? (
          <ActivityIndicator size="small" color={theme.colors.actionTintOnSolid} />
        ) : (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={[
              styles.approvalActionText,
              {
                color: isReadOnlyScope
                  ? theme.colors.mutedForeground
                  : theme.colors.actionTintOnSolid,
              },
            ]}
          >
            {t("mobile.threads.approveAndApply")}
          </Text>
        )}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  approvalActionsRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  approvalActionBtn: {
    flex: 1,
    minHeight: 50,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  approvalActionText: { fontSize: 15, lineHeight: 20, fontWeight: "700", textAlign: "center" },
});
