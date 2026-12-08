import {
  formatRelativeTime,
  resolveDocumentDisplayTitle,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ArchiveDownIcon } from "@solar-icons/react-native/linear/archive-down";
import { LinkRoundIcon } from "@solar-icons/react-native/linear/link-round";
import { MoveToFolderIcon } from "@solar-icons/react-native/linear/move-to-folder";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import { router } from "expo-router";
import React from "react";
import { StyleSheet, View } from "react-native";
import { MobileRow, type MobileRowMetaItem } from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../../theme/tokens.ts";
import { formatInboxExcerptPreview, type MobileInboxItem } from "./inbox-helpers.ts";

export interface InboxTriageRowProps {
  readonly item: MobileInboxItem;
  readonly space: Space | undefined;
  readonly kindLabel: string;
  readonly locale: string;
  readonly hapticsEnabled: boolean;
  readonly readingProgress?: number | undefined;
  readonly onOpenClip: (doc: DocumentSummary) => void;
  readonly onArchive: (doc: DocumentSummary) => void;
  readonly onMove: (doc: DocumentSummary) => void;
  readonly onTrash: (doc: DocumentSummary) => void;
}

export function InboxTriageRow({
  item,
  space,
  kindLabel,
  locale,
  hapticsEnabled,
  readingProgress,
  onOpenClip,
  onArchive,
  onMove,
  onTrash,
}: InboxTriageRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const { doc, isClip, isUnread, sourceHost } = item;
  const title = resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"));
  const cleanedSubtitle = formatInboxExcerptPreview(doc.excerpt, title);
  const meta: MobileRowMetaItem[] = [];

  if (sourceHost) {
    meta.push({
      key: "source",
      label: sourceHost,
      tone: "accent",
      icon: <LinkRoundIcon size={13} color={theme.colors.mutedForeground} />,
    });
  } else if (space) {
    meta.push({
      key: "space",
      label: space.name,
      icon: (
        <View
          style={[
            styles.spaceDot,
            { backgroundColor: resolveSpaceColor(space.color) },
          ]}
        />
      ),
    });
  }

  meta.push({
    key: "time",
    label: formatRelativeTime(doc.updatedAt, { locale }),
  });

  meta.push({
    key: "badge",
    label: isUnread ? t("common.unread") : kindLabel,
    tone: isUnread ? "accent" : "default",
  });

  return (
    <MobileRow
      testID={`inbox-row-${doc.id}`}
      density="card"
      title={title}
      subtitle={cleanedSubtitle}
      meta={meta.slice(0, 3)}
      readingProgress={readingProgress}
      leading={
        isUnread ? (
          <View style={[styles.unreadDot, { backgroundColor: theme.colors.primary }]} />
        ) : undefined
      }
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        if (isClip) {
          onOpenClip(doc);
        } else {
          router.push(`/doc/${doc.id}`);
        }
      }}
      leftSwipeActions={[
        {
          key: "archive",
          label: t("mobile.inbox.swipeArchive"),
          tone: "success",
          icon: <ArchiveDownIcon size={20} color="#ffffff" />,
          onPress: () => onArchive(doc),
        },
      ]}
      rightSwipeActions={[
        {
          key: "move",
          label: t("mobile.inbox.swipeMove"),
          tone: "primary",
          icon: <MoveToFolderIcon size={20} color={theme.colors.onPrimary} />,
          onPress: () => onMove(doc),
        },
        {
          key: "trash",
          label: t("mobile.inbox.swipeTrash"),
          tone: "destructive",
          icon: (
            <TrashBinMinimalisticIcon
              size={20}
              color={theme.isDark ? "#18181b" : "#ffffff"}
            />
          ),
          onPress: () => onTrash(doc),
        },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  spaceDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  unreadDot: {
    width: 9,
    height: 9,
    borderRadius: 4.5,
  },
});
