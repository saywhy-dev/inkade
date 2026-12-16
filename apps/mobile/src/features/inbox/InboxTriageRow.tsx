import {
  DEFAULT_ROW_GESTURE_CONTRACT,
  formatRelativeTime,
  getSwipeActionSpecs,
  resolveDocumentDisplayTitle,
  type DocumentKind,
  type DocumentSummary,
  type Space,
  type SwipeActionSpec,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ArchiveDownIcon } from "@solar-icons/react-native/linear/archive-down";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { LinkRoundIcon } from "@solar-icons/react-native/linear/link-round";
import { ListIcon } from "@solar-icons/react-native/linear/list";
import { MoveToFolderIcon } from "@solar-icons/react-native/linear/move-to-folder";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import { router } from "expo-router";
import React from "react";
import { StyleSheet, View } from "react-native";
import { MobileRow, type MobileRowMetaItem } from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../../theme/tokens.ts";
import {
  buildInboxRowMetaDescriptors,
  formatInboxExcerptPreview,
  type MobileInboxItem,
} from "./inbox-helpers.ts";

const DOC_TYPE_ICON_SIZE = 17;
const SWIPE_ACTION_ICON_SIZE = 19;

function renderInboxDocumentKindIcon(
  kind: DocumentKind,
  color: string,
): React.ReactElement {
  if (kind === "clip") {
    return <LinkRoundIcon size={DOC_TYPE_ICON_SIZE} color={color} />;
  }
  if (kind === "outline") {
    return <ListIcon size={DOC_TYPE_ICON_SIZE} color={color} />;
  }
  return <DocumentTextIcon size={DOC_TYPE_ICON_SIZE} color={color} />;
}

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
  const descriptors = buildInboxRowMetaDescriptors({
    isUnread,
    sourceHost,
    spaceName: space?.name,
    relativeTime: formatRelativeTime(doc.updatedAt, { locale }),
    kindLabel,
  });

  const meta: MobileRowMetaItem[] = descriptors.map((desc) => {
    if (desc.key === "source") {
      return {
        key: desc.key,
        label: desc.label,
        tone: desc.tone,
        icon: <LinkRoundIcon size={13} color={theme.colors.statusIconForeground} />,
      };
    }
    if (desc.key === "space" && space) {
      return {
        key: desc.key,
        label: desc.label,
        tone: desc.tone,
        icon: (
          <View
            style={[
              styles.spaceDot,
              { backgroundColor: resolveSpaceColor(space.color) },
            ]}
          />
        ),
      };
    }
    return {
      key: desc.key,
      label: desc.label,
      tone: desc.tone,
    };
  });

  const mapInboxSwipeSpec = (spec: SwipeActionSpec) => {
    if (spec.key === "archive") {
      return {
        key: spec.key,
        label: t("mobile.inbox.swipeArchive"),
        tone: spec.tone,
        icon: <ArchiveDownIcon size={SWIPE_ACTION_ICON_SIZE} color={theme.colors.success} />,
        onPress: () => onArchive(doc),
      };
    }
    if (spec.key === "move") {
      return {
        key: spec.key,
        label: t("mobile.inbox.swipeMove"),
        tone: spec.tone,
        icon: <MoveToFolderIcon size={SWIPE_ACTION_ICON_SIZE} color={theme.colors.actionTint} />,
        onPress: () => onMove(doc),
      };
    }
    return {
      key: spec.key,
      label: t("mobile.inbox.swipeTrash"),
      tone: spec.tone,
      icon: (
        <TrashBinMinimalisticIcon
          size={SWIPE_ACTION_ICON_SIZE}
          color={theme.colors.destructive}
        />
      ),
      onPress: () => onTrash(doc),
    };
  };

  return (
    <MobileRow
      testID={`inbox-row-${doc.id}`}
      density="card"
      surface="canvas"
      leading={renderInboxDocumentKindIcon(doc.kind, theme.colors.statusIconForeground)}
      alignLeadingToTop
      title={title}
      subtitle={cleanedSubtitle}
      meta={meta.slice(0, 3)}
      readingProgress={readingProgress}
      unreadDot={isUnread}
      onPress={() => {
        if (DEFAULT_ROW_GESTURE_CONTRACT.tap !== "open_detail") return;
        void triggerSelectionHaptic(hapticsEnabled);
        if (isClip) {
          onOpenClip(doc);
        } else {
          router.push(`/doc/${doc.id}`);
        }
      }}
      leftSwipeActions={getSwipeActionSpecs("inbox", "left").map(mapInboxSwipeSpec)}
      rightSwipeActions={getSwipeActionSpecs("inbox", "right").map(mapInboxSwipeSpec)}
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
