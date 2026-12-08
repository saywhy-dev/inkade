import {
  resolveDocumentDisplayTitle,
  type DocumentKind,
  type DocumentSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ChatRoundDotsIcon } from "@solar-icons/react-native/linear/chat-round-dots";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { HighlighterIcon } from "@solar-icons/react-native/linear/highlighter";
import { LinkRoundIcon } from "@solar-icons/react-native/linear/link-round";
import { ListIcon } from "@solar-icons/react-native/linear/list";
import { PinIcon } from "@solar-icons/react-native/linear/pin";
import { router } from "expo-router";
import React from "react";
import { StyleSheet, View } from "react-native";
import {
  formatDocumentExcerptPreview,
  MobileRow,
  type MobileRowMetaItem,
  type MobileRowMicroIndicator,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../../theme/tokens.ts";
import {
  buildDocumentMetaSignals,
  resolveLibraryRowMicroIndicators,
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

  const title = resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"));
  const cleanedSubtitle = formatDocumentExcerptPreview(doc.excerpt, title);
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

  const microKinds = resolveLibraryRowMicroIndicators(doc, {
    hasLinkedThreads,
    hasHighlights,
    hasTasks,
  });
  const iconColor = theme.colors.statusIconForeground;
  const microIndicators: MobileRowMicroIndicator[] = microKinds.map((kind) => {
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

  return (
    <MobileRow
      testID={`library-doc-row-${doc.id}`}
      density="card"
      surface="canvas"
      title={title}
      subtitle={cleanedSubtitle}
      meta={meta}
      microIndicators={microIndicators.length > 0 ? microIndicators : undefined}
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
});
