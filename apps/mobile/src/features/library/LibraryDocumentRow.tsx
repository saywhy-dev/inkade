import {
  resolveDocumentDisplayTitle,
  type DocumentKind,
  type DocumentSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ArchiveIcon } from "@solar-icons/react-native/linear/archive";
import { BookIcon } from "@solar-icons/react-native/linear/book";
import { BookmarkIcon } from "@solar-icons/react-native/linear/bookmark";
import { CalendarMinimalisticIcon } from "@solar-icons/react-native/linear/calendar-minimalistic";
import { CaseIcon } from "@solar-icons/react-native/linear/case";
import { ChatRoundDotsIcon } from "@solar-icons/react-native/linear/chat-round-dots";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { CodeIcon } from "@solar-icons/react-native/linear/code";
import { CompassIcon } from "@solar-icons/react-native/linear/compass";
import { CpuIcon } from "@solar-icons/react-native/linear/cpu";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { FolderIcon } from "@solar-icons/react-native/linear/folder";
import { GlobeIcon } from "@solar-icons/react-native/linear/globe";
import { HeartIcon } from "@solar-icons/react-native/linear/heart";
import { HighlighterIcon } from "@solar-icons/react-native/linear/highlighter";
import { InboxIcon } from "@solar-icons/react-native/linear/inbox";
import { LayersIcon } from "@solar-icons/react-native/linear/layers";
import { LightbulbIcon } from "@solar-icons/react-native/linear/lightbulb";
import { LinkRoundIcon } from "@solar-icons/react-native/linear/link-round";
import { ListIcon } from "@solar-icons/react-native/linear/list";
import { PinIcon } from "@solar-icons/react-native/linear/pin";
import { RocketIcon } from "@solar-icons/react-native/linear/rocket";
import { ServerIcon } from "@solar-icons/react-native/linear/server";
import { ShieldIcon } from "@solar-icons/react-native/linear/shield";
import { StarIcon } from "@solar-icons/react-native/linear/star";
import { StarsMinimalisticIcon } from "@solar-icons/react-native/linear/stars-minimalistic";
import { TagIcon } from "@solar-icons/react-native/linear/tag";
import { TestTubeIcon } from "@solar-icons/react-native/linear/test-tube";
import { router } from "expo-router";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  formatDocumentExcerptPreview,
  MobileRow,
  type MobileRowMetaItem,
  type MobileRowMicroIndicator,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import { resolveSpaceColor } from "../../theme/tokens.ts";
import {
  buildDocumentMetaSignals,
  parseDocumentIcon,
  resolveDocumentStatusBadgeSpec,
  resolveLibraryRowMicroIndicators,
  type DocumentSolarIconName,
  type DocumentStatusBadgeTone,
} from "./library-helpers.ts";

export interface LibraryDocumentRowProps {
  readonly doc: DocumentSummary;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly locale: string;
  readonly hapticsEnabled: boolean;
  readonly readingProgress?: number | undefined;
  readonly hasLinkedThreads?: boolean | undefined;
  readonly hasHighlights?: boolean | undefined;
  readonly hasTasks?: boolean | undefined;
}

const MICRO_INDICATOR_ICON_SIZE = 15;
const DOCUMENT_ICON_SIZE = 16;

type SolarLinearIcon = React.ComponentType<{
  readonly size?: number;
  readonly color?: string;
}>;

const DOCUMENT_ICON_COMPONENTS: Readonly<Record<DocumentSolarIconName, SolarLinearIcon>> = {
  CalendarDays: CalendarMinimalisticIcon,
  Inbox: InboxIcon,
  BookOpen: BookIcon,
  FolderKanban: LayersIcon,
  Folder: FolderIcon,
  Rocket: RocketIcon,
  Cpu: CpuIcon,
  Sparkles: StarsMinimalisticIcon,
  FlaskConical: TestTubeIcon,
  Code2: CodeIcon,
  FileText: DocumentTextIcon,
  Compass: CompassIcon,
  Layers: LayersIcon,
  Lightbulb: LightbulbIcon,
  Shield: ShieldIcon,
  Bookmark: BookmarkIcon,
  Briefcase: CaseIcon,
  Globe: GlobeIcon,
  Archive: ArchiveIcon,
  Heart: HeartIcon,
  Star: StarIcon,
  Terminal: CodeIcon,
  Database: ServerIcon,
  Tag: TagIcon,
};

function resolveStatusBadgeColors(
  theme: MobileTheme,
  tone: DocumentStatusBadgeTone,
): { readonly bg: string; readonly border: string; readonly text: string } {
  if (tone === "info") {
    return { bg: theme.colors.infoSubtle, border: theme.colors.info, text: theme.colors.info };
  }
  if (tone === "success") {
    return {
      bg: theme.colors.successSubtle,
      border: theme.colors.success,
      text: theme.colors.success,
    };
  }
  return {
    bg: theme.colors.subtleSurface,
    border: theme.colors.surfaceRim,
    text: theme.colors.mutedForeground,
  };
}

function renderDocumentRowTitle(
  baseTitle: string,
  iconSpec: ReturnType<typeof parseDocumentIcon>,
  theme: MobileTheme,
): string | React.ReactNode {
  if (iconSpec?.kind === "emoji") {
    return `${iconSpec.glyph} ${baseTitle}`;
  }
  if (iconSpec?.kind !== "solar") {
    return baseTitle;
  }
  const DocGlyph = DOCUMENT_ICON_COMPONENTS[iconSpec.name];
  return (
    <View style={styles.titleWithIcon}>
      <View style={styles.titleIconWrap}>
        <DocGlyph size={DOCUMENT_ICON_SIZE} color={theme.colors.mutedForeground} />
      </View>
      <Text
        numberOfLines={2}
        maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
        style={{
          flex: 1,
          fontSize: theme.typography.rowTitle.fontSize,
          lineHeight: theme.typography.rowTitle.lineHeight,
          fontWeight: theme.typography.rowTitle.fontWeight,
          color: theme.colors.foreground,
        }}
      >
        {baseTitle}
      </Text>
    </View>
  );
}

function renderDocumentStatusBadge(
  docId: string,
  docStatus: DocumentSummary["docStatus"],
  theme: MobileTheme,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): React.ReactNode {
  const statusSpec = resolveDocumentStatusBadgeSpec(docStatus);
  if (!statusSpec) return undefined;
  const badgeColors = resolveStatusBadgeColors(theme, statusSpec.tone);
  return (
    <View
      testID={`library-doc-status-${docId}`}
      style={[
        styles.statusBadge,
        {
          backgroundColor: badgeColors.bg,
          borderColor: badgeColors.border,
          borderWidth: StyleSheet.hairlineWidth,
          borderRadius: theme.radii.pill === 0 ? 0 : 999,
        },
      ]}
    >
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.15}
        style={[styles.statusBadgeText, { color: badgeColors.text }]}
      >
        {t(statusSpec.key)}
      </Text>
    </View>
  );
}

function buildLibraryRowMicroIndicators(
  doc: DocumentSummary,
  flags: {
    readonly hasLinkedThreads: boolean;
    readonly hasHighlights: boolean;
    readonly hasTasks: boolean;
  },
  kindLabels: Readonly<Record<DocumentKind, string>>,
  iconColor: string,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): MobileRowMicroIndicator[] {
  const microKinds = resolveLibraryRowMicroIndicators(doc, flags);
  return microKinds.map((kind) => {
    if (kind === "pinned") {
      return {
        key: "pinned",
        icon: <PinIcon size={MICRO_INDICATOR_ICON_SIZE} color={iconColor} />,
        accessibilityLabel: t("nav.pinned"),
      };
    }
    if (kind === "threads") {
      return {
        key: "threads",
        icon: <ChatRoundDotsIcon size={MICRO_INDICATOR_ICON_SIZE} color={iconColor} />,
        accessibilityLabel: t("mobile.library.hasLinkedThreads"),
      };
    }
    if (kind === "highlights") {
      return {
        key: "highlights",
        icon: <HighlighterIcon size={MICRO_INDICATOR_ICON_SIZE} color={iconColor} />,
        accessibilityLabel: t("mobile.library.hasHighlights"),
      };
    }
    if (kind === "tasks") {
      return {
        key: "tasks",
        icon: <ChecklistMinimalisticIcon size={MICRO_INDICATOR_ICON_SIZE} color={iconColor} />,
        accessibilityLabel: t("mobile.library.hasTasks"),
      };
    }
    if (kind === "clip") {
      return {
        key: "clip",
        icon: <LinkRoundIcon size={MICRO_INDICATOR_ICON_SIZE} color={iconColor} />,
        accessibilityLabel: kindLabels.clip,
      };
    }
    return {
      key: "outline",
      icon: <ListIcon size={MICRO_INDICATOR_ICON_SIZE} color={iconColor} />,
      accessibilityLabel: kindLabels.outline,
    };
  });
}

export function LibraryDocumentRow({
  doc,
  spaceById,
  kindLabels,
  locale,
  hapticsEnabled,
  readingProgress,
  hasLinkedThreads = false,
  hasHighlights = false,
  hasTasks = false,
}: LibraryDocumentRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  const baseTitle = resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"));
  const resolvedIcon = parseDocumentIcon(doc.icon);
  const cleanedSubtitle = formatDocumentExcerptPreview(doc.excerpt, baseTitle);
  const signals = buildDocumentMetaSignals(doc, {
    spaceById,
    resolveColor: resolveSpaceColor,
    kindLabels,
    locale,
  });

  const meta: MobileRowMetaItem[] = signals.map((sig) => ({
    key: sig.key,
    label: sig.label,
    icon: sig.dotColor ? (
      <View style={[styles.spaceDot, { backgroundColor: sig.dotColor }]} />
    ) : undefined,
  }));

  const microIndicators = buildLibraryRowMicroIndicators(
    doc,
    { hasLinkedThreads, hasHighlights, hasTasks },
    kindLabels,
    theme.colors.statusIconForeground,
    t,
  );
  const rowTitle = renderDocumentRowTitle(baseTitle, resolvedIcon, theme);
  const statusBadge = renderDocumentStatusBadge(doc.id, doc.docStatus, theme, t);

  return (
    <MobileRow
      testID={`library-doc-row-${doc.id}`}
      density="card"
      surface="canvas"
      title={rowTitle}
      accessibilityLabel={baseTitle}
      subtitle={cleanedSubtitle}
      meta={meta}
      microIndicators={microIndicators.length > 0 ? microIndicators : undefined}
      trailing={statusBadge}
      readingProgress={readingProgress}
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        router.push(`/doc/${doc.id}`);
      }}
    />
  );
}

const styles = StyleSheet.create({
  spaceDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  titleWithIcon: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
  },
  titleIconWrap: {
    marginTop: 2,
    flexShrink: 0,
  },
  statusBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  statusBadgeText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "600",
  },
});
