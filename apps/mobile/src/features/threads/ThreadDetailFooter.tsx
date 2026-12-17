import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { StyleSheet, View } from "react-native";
import { MobileButton } from "../../components/native/index.ts";

export interface ThreadDetailFooterProps {
  readonly mode: "pending" | "decided";
  readonly submittingAction: "approved" | "denied" | "undo" | null;
  readonly isOperatorReadOnly: boolean;
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly onUndoApproval: () => void;
}

function DecidedApprovalFooter({
  submittingUndo,
  disabled,
  onUndoApproval,
}: {
  readonly submittingUndo: boolean;
  readonly disabled: boolean;
  readonly onUndoApproval: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <View style={styles.approvalActionsRow}>
      <MobileButton
        testID="thread-undo-approval-btn"
        variant="tonal"
        size="md"
        fullWidth
        loading={submittingUndo}
        disabled={disabled}
        label={t("agentControl.undoDecision")}
        onPress={onUndoApproval}
      />
    </View>
  );
}

export function ThreadDetailFooter({
  mode,
  submittingAction,
  isOperatorReadOnly,
  onApprove,
  onReject,
  onUndoApproval,
}: ThreadDetailFooterProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isBusy = submittingAction !== null;

  if (mode === "decided") {
    return (
      <DecidedApprovalFooter
        submittingUndo={submittingAction === "undo"}
        disabled={isBusy || isOperatorReadOnly}
        onUndoApproval={onUndoApproval}
      />
    );
  }

  return (
    <View style={styles.approvalActionsRow}>
      <MobileButton
        testID="thread-reject-approval-btn"
        variant="destructive"
        size="md"
        loading={submittingAction === "denied"}
        disabled={isBusy || isOperatorReadOnly}
        label={t("mobile.threads.rejectApproval")}
        onPress={onReject}
        style={styles.flexButton}
      />
      <MobileButton
        testID="thread-approve-apply-btn"
        variant="primary"
        size="md"
        loading={submittingAction === "approved"}
        disabled={isBusy || isOperatorReadOnly}
        label={t("mobile.threads.approveAndApply")}
        onPress={onApprove}
        style={styles.flexButton}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  approvalActionsRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  flexButton: { flex: 1 },
});
