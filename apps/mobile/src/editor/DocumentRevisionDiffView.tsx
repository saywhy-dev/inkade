import type {
  AuditBatchId,
  RevisionDiffResult,
  SuggestionDecision,
  SuggestionHunk,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { UndoLeftRoundIcon } from "@solar-icons/react-native/linear/undo-left-round";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MobileButton, MobileChip } from "../components/native/index.ts";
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
  readonly isApplyingHunks?: boolean | undefined;
  readonly canApplyHunks?: boolean | undefined;
  readonly hunks?: readonly SuggestionHunk[] | undefined;
  readonly hunkDecisions?: Readonly<Record<string, SuggestionDecision>> | undefined;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly hasBatchConflict?: boolean | undefined;
  readonly isRollingBackBatch?: boolean | undefined;
  readonly onToggleHunkDecision?: ((hunkId: string, next: SuggestionDecision) => void) | undefined;
  readonly onApplyHunks?: (() => void) | undefined;
  readonly onRestore: () => void;
  readonly onRollbackBatch?: (() => void) | undefined;
  readonly onForceRollbackBatch?: (() => void) | undefined;
}

function summarizeHunkSnippet(text: string): string {
  const compact = text.trim().replace(/\s+/g, " ");
  if (!compact) return "∅";
  return compact.length > 90 ? `${compact.slice(0, 89)}…` : compact;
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
  isApplyingHunks = false,
  canApplyHunks = true,
  hunks,
  hunkDecisions,
  batchId,
  hasBatchConflict = false,
  isRollingBackBatch = false,
  onToggleHunkDecision,
  onApplyHunks,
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
  const busy = isRestoring || isRollingBackBatch || isApplyingHunks;
  const rollbackBatch = batchId && onRollbackBatch ? onRollbackBatch : null;
  const forceRollbackBatch = batchId && hasBatchConflict && onForceRollbackBatch ? onForceRollbackBatch : null;
  const reviewHunks =
    !isOutline && hunks && hunks.length > 0 && onToggleHunkDecision && onApplyHunks ? hunks : null;
  const revertedCount = useMemo(() => {
    if (!reviewHunks || !hunkDecisions) return 0;
    return reviewHunks.filter((hunk) => hunkDecisions[hunk.id] === "rejected").length;
  }, [hunkDecisions, reviewHunks]);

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

      {reviewHunks ? (
        <View
          testID="doc-revision-hunk-list"
          style={[
            styles.hunkSection,
            {
              borderRadius: theme.radii.control,
              borderColor: theme.colors.surfaceRim,
              backgroundColor: theme.colors.canvas,
            },
          ]}
        >
          <View style={styles.hunkHeaderRow}>
            <Text style={[styles.hunkSectionTitle, { color: theme.colors.foreground }]}>
              {t("mobile.doc.revisionHunkSectionTitle", { count: reviewHunks.length })}
            </Text>
            <Text
              testID="doc-revision-hunk-reverted-count"
              style={[styles.hunkCount, { color: theme.colors.mutedForeground }]}
            >
              {t("mobile.doc.revisionHunkRevertedCount", { count: revertedCount })}
            </Text>
          </View>
          {reviewHunks.map((hunk) => {
            const decision = hunkDecisions?.[hunk.id] ?? "pending";
            const isReverted = decision === "rejected";
            return (
              <View
                key={hunk.id}
                testID={`doc-revision-hunk-${hunk.id}`}
                style={[
                  styles.hunkCard,
                  {
                    borderRadius: theme.radii.control,
                    borderColor: isReverted ? theme.colors.warning : theme.colors.surfaceRim,
                    backgroundColor: isReverted ? theme.colors.warningSubtle : theme.colors.subtleSurface,
                  },
                ]}
              >
                <Text style={[styles.hunkLineMeta, theme.typography.tabularNums, { color: theme.colors.mutedForeground }]}>
                  {t("mobile.doc.revisionHunkLineRange", {
                    oldLine: hunk.oldStartLine,
                    newLine: hunk.newStartLine,
                  })}
                </Text>
                <Text numberOfLines={2} style={[styles.hunkSnippet, { color: theme.colors.mutedForeground }]}>
                  {`- ${summarizeHunkSnippet(hunk.oldText)}`}
                </Text>
                <Text numberOfLines={2} style={[styles.hunkSnippet, { color: theme.colors.foreground }]}>
                  {`+ ${summarizeHunkSnippet(hunk.newText)}`}
                </Text>
                <View style={styles.hunkToggleRow}>
                  <MobileChip
                    testID={`doc-revision-hunk-keep-${hunk.id}`}
                    label={t("mobile.doc.revisionHunkKeep")}
                    selected={!isReverted}
                    disabled={busy}
                    onPress={() => onToggleHunkDecision?.(hunk.id, "accepted")}
                  />
                  <MobileChip
                    testID={`doc-revision-hunk-revert-${hunk.id}`}
                    label={t("mobile.doc.revisionHunkRevert")}
                    selected={isReverted}
                    tone={isReverted ? "warning" : "default"}
                    disabled={busy}
                    onPress={() => onToggleHunkDecision?.(hunk.id, "rejected")}
                  />
                </View>
              </View>
            );
          })}
          <MobileButton
            testID="doc-revision-apply-hunks-btn"
            variant="primary"
            size="md"
            fullWidth
            disabled={busy || !canApplyHunks || revertedCount === 0}
            label={t("mobile.doc.revisionHunkApply")}
            onPress={() => {
              if (busy || !canApplyHunks || revertedCount === 0) return;
              runAction(() => onApplyHunks?.());
            }}
          />
        </View>
      ) : null}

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
  hunkSection: { padding: 10, borderWidth: StyleSheet.hairlineWidth, gap: 8 },
  hunkHeaderRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  hunkSectionTitle: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  hunkCount: { fontSize: 12, lineHeight: 16 },
  hunkCard: { padding: 8, borderWidth: StyleSheet.hairlineWidth, gap: 4 },
  hunkLineMeta: { fontSize: 11.5, lineHeight: 15 },
  hunkSnippet: { fontSize: 12, lineHeight: 16 },
  hunkToggleRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 4 },
});
