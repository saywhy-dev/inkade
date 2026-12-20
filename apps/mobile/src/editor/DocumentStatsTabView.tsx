import type { DocumentKind, DocumentRecord, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { HashtagIcon } from "@solar-icons/react-native/linear/hashtag";
import { LinkRoundIcon } from "@solar-icons/react-native/linear/link-round";
import { ListIcon } from "@solar-icons/react-native/linear/list";
import { NotesMinimalisticIcon } from "@solar-icons/react-native/linear/notes-minimalistic";
import React from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { MOBILE_NATIVE_I18N_KEYS } from "../components/native/index.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../theme/tokens.ts";
import {
  formatInspectorCount,
  type DocumentInspectorStats,
} from "./document-inspector-helpers.ts";
import { DOCUMENT_KINDS } from "@inkade/core";

export interface SplitMetricNumeral {
  readonly numeral: string;
  readonly unit: string;
}

/**
 * Splits a localized formatted metric string (e.g. `"3 分钟"` or `"3 min"`) into its leading
 * tabular numeral and trailing muted unit label so KPI Bento cards style them on one baseline
 * without duplicating or hardcoding localized unit copy.
 */
function splitLocalizedMetricNumeral(formatted: string): SplitMetricNumeral {
  const trimmed = formatted.trim();
  const match = /^([\d.,]+)\s*(.*)$/.exec(trimmed);
  if (match && match[1]) {
    return {
      numeral: match[1],
      unit: (match[2] ?? "").trim(),
    };
  }
  return { numeral: trimmed, unit: "" };
}

function resolveKindLabelKey(
  kind: DocumentKind,
): "mobile.library.kindArticle" | "mobile.library.kindOutline" | "mobile.library.kindClip" {
  switch (kind) {
    case DOCUMENT_KINDS.byKey.Article:
      return MOBILE_NATIVE_I18N_KEYS.library.kindArticle;
    case DOCUMENT_KINDS.byKey.Outline:
      return MOBILE_NATIVE_I18N_KEYS.library.kindOutline;
    case DOCUMENT_KINDS.byKey.Clip:
      return MOBILE_NATIVE_I18N_KEYS.library.kindClip;
  }
}

function renderKindMicroIcon(kind: DocumentKind, color: string): React.ReactElement {
  switch (kind) {
    case DOCUMENT_KINDS.byKey.Article:
      return <DocumentTextIcon size={13} color={color} />;
    case DOCUMENT_KINDS.byKey.Outline:
      return <ListIcon size={13} color={color} />;
    case DOCUMENT_KINDS.byKey.Clip:
      return <LinkRoundIcon size={13} color={color} />;
  }
}

function StatsBentoCard({
  label,
  icon,
  value,
  unit,
  unitTabular = false,
  tileStyle,
  children,
}: {
  readonly label: string;
  readonly icon: React.ReactElement;
  readonly value: string;
  readonly unit?: string | undefined;
  readonly unitTabular?: boolean | undefined;
  readonly tileStyle: StyleProp<ViewStyle>;
  readonly children?: React.ReactNode | undefined;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  return (
    <View style={tileStyle}>
      <View style={styles.bentoCardHeader}>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.bentoLabel, { color: theme.colors.mutedForeground }]}
        >
          {label}
        </Text>
        <View style={styles.bentoCornerIcon}>{icon}</View>
      </View>
      <View style={styles.bentoValueRow}>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.25}
          style={[styles.bentoValue, { color: theme.colors.foreground }]}
        >
          {value}
        </Text>
        {unit && unit.length > 0 ? (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={[
              styles.bentoUnit,
              unitTabular ? theme.typography.tabularNums : undefined,
              { color: theme.colors.mutedForeground },
            ]}
          >
            {unit}
          </Text>
        ) : null}
      </View>
      {children}
    </View>
  );
}

function StatsPropertyPills({
  document,
  matchedSpace,
  tagCount,
}: {
  readonly document: DocumentRecord;
  readonly matchedSpace: Space | null;
  readonly tagCount: number;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const microPillRadius = theme.radii.pill === 0 ? 0 : 999;
  const microPillStyle = [
    styles.propertyPill,
    {
      backgroundColor: theme.colors.subtleSurface,
      borderColor: theme.colors.surfaceRim,
      borderWidth: StyleSheet.hairlineWidth,
      borderRadius: microPillRadius,
    },
  ];

  return (
    <View testID="doc-info-property-pills" style={styles.propertyPillsWrap}>
      <View style={microPillStyle}>
        {renderKindMicroIcon(document.kind, theme.colors.statusIconForeground)}
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.propertyPillText, { color: theme.colors.foreground }]}
        >
          {t(resolveKindLabelKey(document.kind))}
        </Text>
      </View>

      {matchedSpace ? (
        <View style={microPillStyle}>
          <View
            style={[
              styles.spaceMicroDot,
              { backgroundColor: resolveSpaceColor(matchedSpace.color) },
            ]}
          />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={[styles.propertyPillText, { color: theme.colors.foreground }]}
          >
            {matchedSpace.name}
          </Text>
        </View>
      ) : null}

      <View style={microPillStyle}>
        <HashtagIcon size={13} color={theme.colors.statusIconForeground} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[
            styles.propertyPillText,
            theme.typography.tabularNums,
            { color: theme.colors.foreground },
          ]}
        >
          {`${t("clipper.tagsLabel")} ${tagCount}`}
        </Text>
      </View>
    </View>
  );
}

export function DocumentStatsTabView({
  document,
  matchedSpace,
  stats,
  tagCount,
}: {
  readonly document?: DocumentRecord | undefined;
  readonly matchedSpace: Space | null;
  readonly stats: DocumentInspectorStats;
  readonly tagCount: number;
}): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const taskPercent = Math.round(stats.taskProgress * 100);
  const bentoRadius = theme.radii.pill === 0 ? 0 : 16;
  const readTimeParts = splitLocalizedMetricNumeral(
    t("clipper.popupMetaReadMinutes", { minutes: stats.readingMinutes }),
  );
  const tileStyle = [
    styles.bentoCard,
    {
      backgroundColor: theme.colors.subtleSurface,
      borderColor: theme.colors.surfaceRim,
      borderWidth: StyleSheet.hairlineWidth,
      borderRadius: bentoRadius,
    },
  ];

  return (
    <View testID="doc-stats-bento-grid" style={styles.bentoGrid}>
      <View style={styles.bentoRow}>
        <StatsBentoCard
          label={t("mobile.doc.statsWords")}
          icon={<DocumentTextIcon size={15} color={theme.colors.statusIconForeground} />}
          value={formatInspectorCount(stats.wordCount, i18n.language)}
          tileStyle={tileStyle}
        />
        <StatsBentoCard
          label={t("mobile.doc.statsChars")}
          icon={<NotesMinimalisticIcon size={15} color={theme.colors.statusIconForeground} />}
          value={formatInspectorCount(stats.charCount, i18n.language)}
          tileStyle={tileStyle}
        />
      </View>

      <View style={styles.bentoRow}>
        <StatsBentoCard
          label={t("mobile.doc.statsReadTime")}
          icon={<ClockCircleIcon size={15} color={theme.colors.statusIconForeground} />}
          value={readTimeParts.numeral}
          unit={readTimeParts.unit}
          tileStyle={tileStyle}
        />
        <StatsBentoCard
          label={t("mobile.library.viewTasks")}
          icon={<CheckCircleIcon size={15} color={theme.colors.statusIconForeground} />}
          value={String(stats.completedTasks)}
          unit={`/ ${stats.totalTasks}`}
          unitTabular
          tileStyle={tileStyle}
        >
          <View style={[styles.taskBarTrack, { backgroundColor: theme.colors.hairline }]}>
            <View
              style={[
                styles.taskBarFill,
                {
                  width: `${taskPercent}%`,
                  backgroundColor:
                    stats.totalTasks > 0 && stats.remainingTasks === 0
                      ? theme.colors.success
                      : theme.colors.actionTint,
                },
              ]}
            />
          </View>
          {stats.totalTasks > 0 ? (
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.15}
              style={[styles.bentoMeta, { color: theme.colors.mutedForeground }]}
            >
              {t("mobile.doc.tasksRemaining", { count: stats.remainingTasks })}
            </Text>
          ) : null}
        </StatsBentoCard>
      </View>

      {document ? (
        <StatsPropertyPills
          document={document}
          matchedSpace={matchedSpace}
          tagCount={tagCount}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bentoGrid: { gap: 10, paddingBottom: 8 },
  bentoRow: { flexDirection: "row", alignItems: "stretch", gap: 10 },
  bentoCard: { flex: 1, padding: 15, gap: 6, justifyContent: "flex-start" },
  bentoCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  bentoCornerIcon: { opacity: 0.72 },
  bentoLabel: { flex: 1, fontSize: 13, lineHeight: 18, fontWeight: "600" },
  bentoValueRow: { flexDirection: "row", alignItems: "baseline", gap: 4, flexWrap: "wrap" },
  bentoValue: {
    fontSize: 26,
    lineHeight: 30,
    fontWeight: "700",
    letterSpacing: -0.6,
    fontVariant: ["tabular-nums"],
  },
  bentoUnit: { fontSize: 14, lineHeight: 20, fontWeight: "500" },
  bentoMeta: { fontSize: 13, lineHeight: 18, fontVariant: ["tabular-nums"] },
  propertyPillsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    paddingTop: 4,
  },
  propertyPill: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 5,
    gap: 5,
  },
  propertyPillText: { fontSize: 13, lineHeight: 17, fontWeight: "500" },
  spaceMicroDot: { width: 7, height: 7, borderRadius: 3.5 },
  taskBarTrack: { height: 5, borderRadius: 3, overflow: "hidden", marginTop: 2 },
  taskBarFill: { height: 5, borderRadius: 3 },
});
