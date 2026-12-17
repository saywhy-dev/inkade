import type { AuditBatchId, RevisionDiffResult } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { UndoLeftRoundIcon } from "@solar-icons/react-native/linear/undo-left-round";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MobileButton } from "../components/native/index.ts";
import { buildUnifiedDiffLinesFromHunks } from "../components/threads/thread-diff-helpers.ts";
import { ThreadDiffPreview } from "../components/threads/ThreadDiffPreview.tsx";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

export interface DocumentRevisionDiffViewProps {
  readonly diff: RevisionDiffResult | null;
  readonly oldText: string;
  readonly newText: string;
  readonly title?: string | undefined;
  readonly isOutline: boolean;
  readonly isRestoring: boolean;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly hasBatchConflict?: boolean | undefined;
  readonly isRollingBackBatch?: boolean | undefined;
  readonly onRestore: () => void;
  readonly onRollbackBatch?: (() => void) | undefined;
  readonly onForceRollbackBatch?: (() => void) | undefined;
}

/**
 * Native document revision diff card reusing precomputed `RevisionDiffHunk` rows when
 * available (falling back to `ThreadDiffPreview` text diff only when hunks are absent),
 * with one-tap restore and optional batch rollback + conflict force confirmation.
 */
export function DocumentRevisionDiffView({
  diff,
  oldText,
  newText,
  title,
  isOutline,
  isRestoring,
  batchId,
  hasBatchConflict = false,
  isRollingBackBatch = false,
  onRestore,
  onRollbackBatch,
  onForceRollbackBatch,
}: DocumentRevisionDiffViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const hunkLines = useMemo(
    () => (diff && diff.hunks.length > 0 ? buildUnifiedDiffLinesFromHunks(diff.hunks) : undefined),
    [diff],
  );
  const hasChanges = Boolean(hunkLines && hunkLines.length > 0) || oldText !== newText;
  const busy = isRestoring || isRollingBackBatch;
  const rollbackBatch = batchId && onRollbackBatch ? onRollbackBatch : null;
  const forceRollbackBatch = batchId && hasBatchConflict && onForceRollbackBatch ? onForceRollbackBatch : null;

  const runAction = (action: () => void): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    action();
  };

  return (
    <View
      testID="doc-revision-diff-preview"
      style={[
        styles.diffCard,
        {
          backgroundColor: theme.colors.subtleSurface,
          borderColor: theme.colors.surfaceRim,
          borderRadius: theme.radii.card,
        },
      ]}
    >
      {isOutline ? (
        <Text
          maxFontSizeMultiplier={1.2}
          style={[styles.outlineNote, { color: theme.colors.mutedForeground }]}
        >
          {t("diff.outlineSnapshotDiffNote")}
        </Text>
      ) : null}

      {hasChanges ? (
        <ThreadDiffPreview
          lines={hunkLines}
          oldText={hunkLines ? undefined : oldText}
          newText={hunkLines ? undefined : newText}
          additions={diff?.additions ?? 0}
          deletions={diff?.deletions ?? 0}
          title={title}
        />
      ) : (
        <View style={styles.noChangesWrap}>
          <Text style={[styles.noChangesTitle, { color: theme.colors.foreground }]}>
            {t("diff.noChangesTitle")}
          </Text>
          <Text style={[styles.noChangesDesc, { color: theme.colors.mutedForeground }]}>
            {t("diff.noChangesDesc")}
          </Text>
        </View>
      )}

      {forceRollbackBatch ? (
        <View
          testID="doc-revision-batch-conflict-banner"
          style={[
            styles.conflictCard,
            {
              borderRadius: theme.radii.control,
              borderColor: theme.colors.warning,
              backgroundColor: theme.colors.warningSubtle,
            },
          ]}
        >
          <Text style={[styles.conflictTitle, { color: theme.colors.foreground }]}>
            {t("inbox.undoBatchConflictTitle")}
          </Text>
          <Text style={[styles.conflictDesc, { color: theme.colors.mutedForeground }]}>
            {t("inbox.undoBatchConflictDesc")}
          </Text>
          <MobileButton
            testID="doc-revision-force-rollback-batch-btn"
            variant="destructive"
            size="md"
            fullWidth
            disabled={busy}
            label={t("inbox.undoBatchForceConfirm")}
            onPress={() => runAction(forceRollbackBatch)}
          />
        </View>
      ) : null}

      <View style={styles.actionsRow}>
        {rollbackBatch ? (
          <Pressable
            testID="doc-revision-rollback-batch-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.doc.revisionRollbackBatch")}
            disabled={busy}
            onPress={() => runAction(rollbackBatch)}
            style={({ pressed }) => [
              styles.secondaryBtn,
              {
                borderRadius: theme.radii.control,
                borderColor: theme.colors.surfaceRim,
                backgroundColor: theme.colors.canvas,
                opacity: busy || pressed ? 0.72 : 1,
              },
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.secondaryBtnLabel, { color: theme.colors.foreground }]}
            >
              {t("mobile.doc.revisionRollbackBatch")}
            </Text>
          </Pressable>
        ) : null}

        <Pressable
          testID="doc-revision-restore-btn"
          accessibilityRole="button"
          accessibilityLabel={t("diff.restoreVersion")}
          disabled={busy}
          onPress={() => runAction(onRestore)}
          style={({ pressed }) => [
            styles.restoreBtn,
            {
              borderRadius: theme.radii.control,
              backgroundColor: theme.colors.actionTint,
              opacity: busy || pressed ? 0.78 : 1,
            },
          ]}
        >
          <UndoLeftRoundIcon size={16} color={theme.colors.actionTintOnSolid} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={[styles.restoreBtnLabel, { color: theme.colors.actionTintOnSolid }]}
          >
            {t("diff.restoreVersion")}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  diffCard: { padding: 12, borderWidth: StyleSheet.hairlineWidth, gap: 10 },
  outlineNote: { fontSize: 12.5, lineHeight: 17 },
  noChangesWrap: { gap: 2 },
  noChangesTitle: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  noChangesDesc: { fontSize: 12.5, lineHeight: 17 },
  actionsRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  restoreBtn: {
    flex: 1,
    minWidth: 140,
    minHeight: 42,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  restoreBtnLabel: { fontSize: 14, lineHeight: 19, fontWeight: "600" },
  secondaryBtn: {
    flex: 1,
    minWidth: 130,
    minHeight: 42,
    paddingHorizontal: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryBtnLabel: { fontSize: 13.5, lineHeight: 19, fontWeight: "600" },
  conflictCard: { padding: 10, borderWidth: StyleSheet.hairlineWidth, gap: 6 },
  conflictTitle: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  conflictDesc: { fontSize: 12, lineHeight: 17 },
});
