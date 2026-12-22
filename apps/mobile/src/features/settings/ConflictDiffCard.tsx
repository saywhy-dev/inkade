import type { InlineTokenDiff } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ShieldWarningIcon } from "@solar-icons/react-native/linear/shield-warning";
import React from "react";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { MobileTheme } from "../../theme/tokens.ts";
import { ConflictWebEscalation } from "./ConflictWebEscalation.tsx";
import type { ConflictDiffViewModel } from "./settings-helpers.ts";

const MONO_FONT = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "monospace",
});

function ConflictDiffTokens({
  tokens,
  additions,
  deletions,
  theme,
}: {
  readonly tokens: readonly InlineTokenDiff[];
  readonly additions: number;
  readonly deletions: number;
  readonly theme: MobileTheme;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <View
      style={[
        styles.diffBox,
        { backgroundColor: theme.colors.canvas, borderRadius: theme.radii.control },
      ]}
    >
      <Text style={[styles.diffStats, { color: theme.colors.mutedForeground }]}>
        {t("sync.mergeDiffStats", { additions, deletions })}
      </Text>
      <Text
        numberOfLines={8}
        style={[styles.diffCode, { fontFamily: MONO_FONT, color: theme.colors.codeForeground }]}
      >
        {tokens.map((tok, idx) => {
          const key = `cf-${idx}`;
          if (tok.kind === "insert") {
            return (
              <Text
                key={key}
                style={{
                  backgroundColor: theme.colors.successSubtle,
                  color: theme.colors.success,
                  fontWeight: "600",
                }}
              >
                {tok.text}
              </Text>
            );
          }
          if (tok.kind === "delete") {
            return (
              <Text
                key={key}
                style={[
                  styles.deletedText,
                  {
                    backgroundColor: theme.colors.destructiveSubtle,
                    color: theme.colors.destructive,
                  },
                ]}
              >
                {tok.text}
              </Text>
            );
          }
          return <React.Fragment key={key}>{tok.text}</React.Fragment>;
        })}
      </Text>
    </View>
  );
}

function ConflictActionButtons({
  mutationId,
  isBusy,
  canResolve,
  theme,
  onResolve,
}: {
  readonly mutationId: string;
  readonly isBusy: boolean;
  readonly canResolve: boolean;
  readonly theme: MobileTheme;
  readonly onResolve: (mutationId: string, strategy: "keep_local" | "use_remote") => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  return (
    <View style={styles.actionsRow}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("mobile.settings.conflictKeepLocal")}
        disabled={isBusy || !canResolve}
        onPress={() => onResolve(mutationId, "keep_local")}
        style={({ pressed }) => [
          styles.actionBtn,
          {
            backgroundColor: theme.colors.actionTint,
            borderRadius: theme.radii.control,
            opacity: isBusy ? 0.65 : 1,
            transform: [{ scale: pressed && !isBusy ? pressScale : 1 }],
          },
        ]}
      >
        {isBusy ? (
          <ActivityIndicator size="small" color={theme.colors.actionTintOnSolid} />
        ) : (
          <Text style={[styles.actionBtnText, { color: theme.colors.actionTintOnSolid }]}>
            {t("mobile.settings.conflictKeepLocal")}
          </Text>
        )}
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("mobile.settings.conflictUseRemote")}
        disabled={isBusy || !canResolve}
        onPress={() => onResolve(mutationId, "use_remote")}
        style={({ pressed }) => [
          styles.actionBtn,
          {
            backgroundColor: theme.colors.canvas,
            borderRadius: theme.radii.control,
            opacity: isBusy ? 0.65 : 1,
            transform: [{ scale: pressed && !isBusy ? pressScale : 1 }],
          },
        ]}
      >
        <Text style={[styles.actionBtnText, { color: theme.colors.foreground }]}>
          {t("mobile.settings.conflictUseRemote")}
        </Text>
      </Pressable>
    </View>
  );
}

export function ConflictDiffCard({
  vm,
  isBusy,
  canResolve,
  webUrl,
  theme,
  onResolve,
  onOpenInWeb,
  onExportSnapshot,
}: {
  readonly vm: ConflictDiffViewModel;
  readonly isBusy: boolean;
  readonly canResolve: boolean;
  readonly webUrl: string | null;
  readonly theme: MobileTheme;
  readonly onResolve: (mutationId: string, strategy: "keep_local" | "use_remote") => void;
  readonly onOpenInWeb: (url: string) => void;
  readonly onExportSnapshot?: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.colors.subtleSurface, borderRadius: theme.radii.control },
      ]}
    >
      <View style={styles.cardHeader}>
        <ShieldWarningIcon size={18} color={theme.colors.warning} />
        <View style={styles.cardHeaderText}>
          <Text numberOfLines={1} style={[styles.docLabel, { color: theme.colors.foreground }]}>
            {t("sync.conflictDocumentLabel", { doc: vm.documentId })}
          </Text>
          <Text style={[styles.metaLabel, { color: theme.colors.mutedForeground }]}>
            {t("sync.conflictVersionsMeta", {
              baseVersion: vm.baseVersion,
              serverVersion: vm.serverVersion,
            })}
          </Text>
        </View>
      </View>

      <View style={styles.sideBySide}>
        <View
          style={[
            styles.excerptBox,
            { backgroundColor: theme.colors.canvas, borderRadius: theme.radii.control },
          ]}
        >
          <Text style={[styles.excerptHeading, { color: theme.colors.actionTint }]}>
            {t("sync.conflictYourDraft")}
          </Text>
          <Text numberOfLines={4} style={[styles.excerptText, { color: theme.colors.foreground }]}>
            {vm.localExcerpt || t("mobile.common.empty")}
          </Text>
        </View>

        <View
          style={[
            styles.excerptBox,
            { backgroundColor: theme.colors.canvas, borderRadius: theme.radii.control },
          ]}
        >
          <Text style={[styles.excerptHeading, { color: theme.colors.info }]}>
            {t("sync.conflictServerVersion")}
          </Text>
          <Text numberOfLines={4} style={[styles.excerptText, { color: theme.colors.foreground }]}>
            {vm.serverExcerpt || t("mobile.common.empty")}
          </Text>
        </View>
      </View>

      {vm.tokens.length > 0 ? (
        <ConflictDiffTokens
          tokens={vm.tokens}
          additions={vm.additions}
          deletions={vm.deletions}
          theme={theme}
        />
      ) : null}

      <View style={styles.impactBox}>
        <Text style={[styles.impactText, { color: theme.colors.mutedForeground }]}>
          {t("mobile.settings.conflictImpactLocal")}
        </Text>
        <Text style={[styles.impactText, { color: theme.colors.mutedForeground }]}>
          {t("mobile.settings.conflictImpactRemote")}
        </Text>
      </View>

      <ConflictActionButtons
        mutationId={vm.mutationId}
        isBusy={isBusy}
        canResolve={canResolve}
        theme={theme}
        onResolve={onResolve}
      />

      {onExportSnapshot ? (
        <Pressable
          testID="conflict-export-snapshot-btn"
          accessibilityRole="button"
          onPress={onExportSnapshot}
          style={[
            styles.exportBtn,
            {
              borderColor: theme.colors.hairline,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <Text style={[styles.exportBtnText, { color: theme.colors.foreground }]}>
            {t("mobile.settings.conflictExportLocalBtn")}
          </Text>
        </Pressable>
      ) : null}

      <ConflictWebEscalation
        isOutline={vm.isOutline}
        webUrl={webUrl}
        onOpenInWeb={onOpenInWeb}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 14, gap: 12 },
  cardHeader: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  cardHeaderText: { flex: 1, gap: 2 },
  docLabel: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  metaLabel: { fontSize: 13, lineHeight: 17 },
  sideBySide: { flexDirection: "row", gap: 8 },
  excerptBox: { flex: 1, padding: 10, gap: 4 },
  excerptHeading: { fontSize: 13, lineHeight: 17, fontWeight: "700" },
  excerptText: { fontSize: 13.5, lineHeight: 19 },
  diffBox: { padding: 10, gap: 6 },
  diffStats: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
  diffCode: { fontSize: 13, lineHeight: 19 },
  deletedText: { textDecorationLine: "line-through" },
  impactBox: { gap: 2 },
  impactText: { fontSize: 12, lineHeight: 16 },
  exportBtn: {
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
  exportBtnText: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
  actionsRow: { flexDirection: "row", gap: 10 },
  actionBtn: {
    flex: 1,
    minHeight: 46,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  actionBtnText: { fontSize: 14, lineHeight: 18, fontWeight: "600", textAlign: "center" },
});
