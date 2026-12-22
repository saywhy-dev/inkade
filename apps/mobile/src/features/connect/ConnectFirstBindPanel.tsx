import type { MigrationTargetPreflight } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { MobileButton } from "../../components/native/index.ts";
import type { FirstBindMigrationCheckpoint } from "../../storage/local-vault-registry.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface ConnectFirstBindPanelProps {
  readonly isLocalVaultActive: boolean;
  readonly isReauth: boolean;
  readonly pendingCheckpoint: FirstBindMigrationCheckpoint | null;
  readonly readyEmptyTarget?: boolean | undefined;
  readonly nonEmptyPromptVisible: boolean;
  readonly pristineSeedCount: number;
  readonly pristineSeedDocs?: MigrationTargetPreflight["pristineSeedDocuments"] | undefined;
  readonly migrationBusy: boolean;
  readonly onStartMigration?: (() => void) | undefined;
  readonly onKeepLocalOnly: () => void;
  readonly onResumeMigration: () => void;
  readonly onAbandonMigration: () => void;
  readonly onConfirmPurgePristineSeeds: () => void;
  readonly onNonEmptySwitchWorkspace: () => void;
  readonly onNonEmptyLoginWithoutUpload: () => void;
  readonly onNonEmptyCancel: () => void;
}

/**
 * First-bind migration & local-only decision controls displayed on `/connect`:
 * - Checkpoint resume / abandon banner when a prior bind run stopped mid-way
 * - Explicit non-empty target decision panel (never auto-merges)
 * - Pristine seed purge confirmation
 * - "Keep local only" action returning straight to `/(tabs)/daily` with zero remote writes
 */
export function ConnectFirstBindPanel({
  isLocalVaultActive,
  isReauth,
  pendingCheckpoint,
  readyEmptyTarget = false,
  nonEmptyPromptVisible,
  pristineSeedCount,
  pristineSeedDocs = [],
  migrationBusy,
  onStartMigration,
  onKeepLocalOnly,
  onResumeMigration,
  onAbandonMigration,
  onConfirmPurgePristineSeeds,
  onNonEmptySwitchWorkspace,
  onNonEmptyLoginWithoutUpload,
  onNonEmptyCancel,
}: ConnectFirstBindPanelProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const { bodySecondary, caption } = theme.typography;

  if (isReauth && !pendingCheckpoint && !nonEmptyPromptVisible && !readyEmptyTarget) {
    return null;
  }

  return (
    <View style={styles.stack}>
      {readyEmptyTarget && onStartMigration ? (
        <View
          testID="connect-empty-target-panel"
          style={[
            styles.card,
            {
              backgroundColor: theme.colors.subtleSurface,
              borderRadius: theme.radii.control,
              borderColor: theme.colors.hairline,
              borderWidth: StyleSheet.hairlineWidth,
            },
          ]}
        >
          <Text
            style={[
              styles.cardTitle,
              {
                color: theme.colors.foreground,
                fontSize: bodySecondary.fontSize,
                lineHeight: bodySecondary.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.migrationTargetEmptyTitle")}
          </Text>
          <Text
            style={[
              styles.cardBody,
              {
                color: theme.colors.mutedForeground,
                fontSize: caption.fontSize,
                lineHeight: caption.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.migrationTargetEmptyDesc")}
          </Text>
          <View style={styles.buttonColumn}>
            <MobileButton
              testID="connect-start-migration-btn"
              variant="primary"
              size="md"
              disabled={migrationBusy}
              loading={migrationBusy}
              label={t("mobile.connect.startMigrationBtn")}
              onPress={onStartMigration}
            />
            <MobileButton
              testID="connect-empty-login-only-btn"
              variant="secondary"
              size="md"
              disabled={migrationBusy}
              label={t("mobile.connect.nonEmptyLoginOnlyBtn")}
              onPress={onNonEmptyLoginWithoutUpload}
            />
            <MobileButton
              testID="connect-empty-cancel-btn"
              variant="ghost"
              size="md"
              disabled={migrationBusy}
              label={t("mobile.connect.nonEmptyCancelBtn")}
              onPress={onNonEmptyCancel}
            />
          </View>
        </View>
      ) : null}
      {pendingCheckpoint ? (
        <View
          testID="connect-migration-resume-banner"
          style={[
            styles.card,
            {
              backgroundColor: theme.colors.warningSubtle,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <Text
            style={[
              styles.cardTitle,
              {
                color: theme.colors.warning,
                fontSize: bodySecondary.fontSize,
                lineHeight: bodySecondary.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.resumeMigrationTitle")}
          </Text>
          <Text
            style={[
              styles.cardBody,
              {
                color: theme.colors.foreground,
                fontSize: caption.fontSize,
                lineHeight: caption.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.resumeMigrationDesc", {
              phase: pendingCheckpoint.resumeFromPhase ?? pendingCheckpoint.phase,
            })}
          </Text>
          <View style={styles.buttonRow}>
            <MobileButton
              testID="connect-resume-migration-btn"
              variant="primary"
              size="md"
              disabled={migrationBusy}
              loading={migrationBusy}
              label={t("mobile.connect.resumeMigrationBtn")}
              onPress={onResumeMigration}
            />
            <MobileButton
              testID="connect-abandon-migration-btn"
              variant="ghost"
              size="md"
              disabled={migrationBusy}
              label={t("mobile.connect.abandonMigrationBtn")}
              onPress={onAbandonMigration}
            />
          </View>
        </View>
      ) : null}

      {pristineSeedCount > 0 ? (
        <View
          testID="connect-pristine-seed-banner"
          style={[
            styles.card,
            {
              backgroundColor: theme.colors.subtleSurface,
              borderRadius: theme.radii.control,
              borderColor: theme.colors.hairline,
              borderWidth: StyleSheet.hairlineWidth,
            },
          ]}
        >
          <Text
            style={[
              styles.cardTitle,
              {
                color: theme.colors.foreground,
                fontSize: bodySecondary.fontSize,
                lineHeight: bodySecondary.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.pristineSeedsTitle")}
          </Text>
          <Text
            style={[
              styles.cardBody,
              {
                color: theme.colors.mutedForeground,
                fontSize: caption.fontSize,
                lineHeight: caption.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.pristineSeedsDesc", { count: pristineSeedCount })}
          </Text>
          {pristineSeedDocs.length > 0 ? (
            <View testID="connect-pristine-seed-list" style={styles.seedList}>
              {pristineSeedDocs.map((seed) => (
                <Text
                  key={seed.documentId}
                  style={[styles.seedItem, { color: theme.colors.foreground, fontSize: caption.fontSize }]}
                >
                  {`• ${seed.title || t("mobile.connect.pristineSeedItemFallback")}`}
                </Text>
              ))}
            </View>
          ) : null}
          <MobileButton
            testID="connect-purge-seeds-confirm-btn"
            variant="primary"
            size="md"
            disabled={migrationBusy}
            loading={migrationBusy}
            label={t("mobile.connect.pristineSeedsConfirmBtn")}
            onPress={onConfirmPurgePristineSeeds}
          />
        </View>
      ) : null}

      {nonEmptyPromptVisible ? (
        <View
          testID="connect-non-empty-target-panel"
          style={[
            styles.card,
            {
              backgroundColor: theme.colors.destructiveSubtle,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <Text
            style={[
              styles.cardTitle,
              {
                color: theme.colors.destructive,
                fontSize: bodySecondary.fontSize,
                lineHeight: bodySecondary.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.nonEmptyTargetTitle")}
          </Text>
          <Text
            style={[
              styles.cardBody,
              {
                color: theme.colors.foreground,
                fontSize: caption.fontSize,
                lineHeight: caption.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.nonEmptyTargetDesc")}
          </Text>
          <View style={styles.buttonColumn}>
            <MobileButton
              testID="connect-non-empty-switch-btn"
              variant="primary"
              size="md"
              disabled={migrationBusy}
              label={t("mobile.connect.nonEmptySwitchWorkspaceBtn")}
              onPress={onNonEmptySwitchWorkspace}
            />
            <MobileButton
              testID="connect-non-empty-login-only-btn"
              variant="secondary"
              size="md"
              disabled={migrationBusy}
              label={t("mobile.connect.nonEmptyLoginOnlyBtn")}
              onPress={onNonEmptyLoginWithoutUpload}
            />
            <MobileButton
              testID="connect-non-empty-cancel-btn"
              variant="ghost"
              size="md"
              disabled={migrationBusy}
              label={t("mobile.connect.nonEmptyCancelBtn")}
              onPress={onNonEmptyCancel}
            />
          </View>
        </View>
      ) : null}

      {isLocalVaultActive && !isReauth ? (
        <MobileButton
          testID="connect-keep-local-only-btn"
          variant="ghost"
          size="md"
          disabled={migrationBusy}
          label={t("mobile.connect.keepLocalOnlyBtn")}
          onPress={onKeepLocalOnly}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 14 },
  card: { padding: 14, gap: 10 },
  cardTitle: { fontWeight: "600" },
  cardBody: { fontWeight: "400" },
  buttonRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  buttonColumn: { gap: 8 },
  seedList: { gap: 2, paddingLeft: 4 },
  seedItem: { fontWeight: "500" },
});
