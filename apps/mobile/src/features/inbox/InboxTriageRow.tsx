import {
  DEFAULT_ROW_GESTURE_CONTRACT,
  DOCUMENT_KINDS,
  formatRelativeTime,
  getSwipeActionSpecs,
  resolveDocumentDisplayTitle,
  type AdeThreadBinding,
  type AuditBatchId,
  type DocumentKind,
  type DocumentSummary,
  type EntityRef,
  type Space,
  type SwipeActionSpec,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ArchiveDownIcon } from "@solar-icons/react-native/linear/archive-down";
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { LinkRoundIcon } from "@solar-icons/react-native/linear/link-round";
import { ListIcon } from "@solar-icons/react-native/linear/list";
import { MenuDotsIcon } from "@solar-icons/react-native/linear/menu-dots";
import { MoveToFolderIcon } from "@solar-icons/react-native/linear/move-to-folder";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import { useRouter } from "expo-router";
import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  MobileButton,
  MobileRow,
  resolveCompactHitSlop,
  resolveMobileTouchTarget,
  type MobileRowMetaItem,
  type MobileSwipeAction,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { buildMobileDocumentRoutePath } from "../../shell/deep-link-mapper.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor, type MobileTheme } from "../../theme/tokens.ts";
import {
  buildInboxRowMetaDescriptors,
  formatInboxExcerptPreview,
  formatInboxSnoozeWakeTime,
  type MobileInboxCommentReplyEntry,
  type MobileInboxConflictEntry,
  type MobileInboxEntry,
  type MobileInboxItem,
} from "./inbox-helpers.ts";
import { InboxPendingRow } from "./InboxPendingRow.tsx";

const DOC_TYPE_ICON_SIZE = 17;
const SWIPE_ACTION_ICON_SIZE = 19;

function renderInboxDocumentKindIcon(
  kind: DocumentKind,
  color: string,
): React.ReactElement {
  if (kind === DOCUMENT_KINDS.byKey.Clip) {
    return <LinkRoundIcon size={DOC_TYPE_ICON_SIZE} color={color} />;
  }
  if (kind === DOCUMENT_KINDS.byKey.Outline) {
    return <ListIcon size={DOC_TYPE_ICON_SIZE} color={color} />;
  }
  return <DocumentTextIcon size={DOC_TYPE_ICON_SIZE} color={color} />;
}

export interface InboxTriageRowProps {
  readonly entry: MobileInboxEntry;
  readonly space: Space | undefined;
  readonly spaces?: readonly Space[] | undefined;
  readonly kindLabel: string;
  readonly locale: string;
  readonly viewerUserId?: string | null | undefined;
  readonly hapticsEnabled: boolean;
  readonly isOperatorReadOnly?: boolean | undefined;
  readonly isFocused?: boolean | undefined;
  readonly readingProgress?: number | undefined;
  readonly onPressIn?: (() => void) | undefined;
  readonly onOpenClip: (doc: DocumentSummary) => void;
  readonly onOpenDocActions?: ((doc: DocumentSummary) => void) | undefined;
  readonly onArchive: (doc: DocumentSummary) => void;
  readonly onMove: (doc: DocumentSummary) => void;
  readonly onTrash: (doc: DocumentSummary) => void;
  readonly onSnooze?: ((doc: DocumentSummary) => void) | undefined;
  readonly onUnsnooze?: ((doc: DocumentSummary) => void) | undefined;
  readonly onApproveBinding?: ((binding: AdeThreadBinding, note?: string) => void) | undefined;
  readonly onAdjustBinding?: ((binding: AdeThreadBinding, note: string) => void) | undefined;
  readonly onRejectBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onUndoBindingApproval?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onRetryBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onArchiveBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onCancelBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenConflict?: ((entry: MobileInboxConflictEntry) => void) | undefined;
  readonly onOpenDigest?: ((doc: DocumentSummary) => void) | undefined;
  readonly onOpenDigestDiff?: ((doc: DocumentSummary) => void) | undefined;
  readonly onUndoDigestBatch?: ((batchId: AuditBatchId) => void) | undefined;
  readonly onOpenCommentReply?: ((entry: MobileInboxCommentReplyEntry) => void) | undefined;
  readonly onOpenTarget?:
    | ((target: EntityRef, options?: { readonly reviewDiff?: boolean | undefined }) => void)
    | undefined;
}

function buildDocRowMeta(input: {
  readonly item: MobileInboxItem;
  readonly space: Space | undefined;
  readonly locale: string;
  readonly kindLabel: string;
  readonly theme: MobileTheme;
}): readonly MobileRowMetaItem[] {
  const relativeTime = formatRelativeTime(input.item.doc.updatedAt, { locale: input.locale });
  const descriptors = buildInboxRowMetaDescriptors({
    isUnread: input.item.isUnread,
    sourceHost: input.item.sourceHost,
    spaceName: input.space?.name,
    relativeTime,
    kindLabel: input.kindLabel,
  });
  const meta = descriptors.map((desc) => {
    if (desc.key === "source") {
      return {
        key: desc.key,
        label: desc.label,
        tone: desc.tone,
        icon: <LinkRoundIcon size={13} color={input.theme.colors.statusIconForeground} />,
      };
    }
    if (desc.key === "space" && input.space) {
      return {
        key: desc.key,
        label: desc.label,
        tone: desc.tone,
        icon: (
          <View
            style={[styles.spaceDot, { backgroundColor: resolveSpaceColor(input.space.color) }]}
          />
        ),
      };
    }
    return { key: desc.key, label: desc.label, tone: desc.tone };
  });
  return meta;
}

function mapInboxSwipeSpec(
  spec: SwipeActionSpec,
  doc: DocumentSummary,
  t: ReturnType<typeof useInkadeTranslation>["t"],
  theme: MobileTheme,
  onArchive: (doc: DocumentSummary) => void,
  onMove: (doc: DocumentSummary) => void,
  onTrash: (doc: DocumentSummary) => void,
): MobileSwipeAction {
  if (spec.key === "archive") {
    return {
      key: spec.key,
      label: t("mobile.inbox.swipeArchive"),
      tone: spec.tone,
      testID: `inbox-swipe-archive-${doc.id}`,
      icon: <ArchiveDownIcon size={SWIPE_ACTION_ICON_SIZE} color={theme.colors.success} />,
      onPress: () => onArchive(doc),
    };
  }
  if (spec.key === "move") {
    return {
      key: spec.key,
      label: t("mobile.inbox.swipeMove"),
      tone: spec.tone,
      testID: `inbox-swipe-move-${doc.id}`,
      icon: <MoveToFolderIcon size={SWIPE_ACTION_ICON_SIZE} color={theme.colors.actionTint} />,
      onPress: () => onMove(doc),
    };
  }
  return {
    key: spec.key,
    label: t("mobile.inbox.swipeTrash"),
    tone: spec.tone,
    testID: `inbox-swipe-trash-${doc.id}`,
    icon: (
      <TrashBinMinimalisticIcon size={SWIPE_ACTION_ICON_SIZE} color={theme.colors.destructive} />
    ),
    onPress: () => onTrash(doc),
  };
}

function InboxDocumentRow({
  entry,
  space,
  kindLabel,
  locale,
  hapticsEnabled,
  isOperatorReadOnly,
  readingProgress,
  onOpenClip,
  onOpenDocActions,
  onPressIn,
  onArchive,
  onMove,
  onTrash,
  onSnooze,
  onUnsnooze,
}: {
  readonly entry: Extract<MobileInboxEntry, { kind: "clip" }>;
  readonly space: Space | undefined;
  readonly kindLabel: string;
  readonly locale: string;
  readonly hapticsEnabled: boolean;
  readonly isOperatorReadOnly?: boolean | undefined;
  readonly readingProgress: number | undefined;
  readonly onPressIn?: (() => void) | undefined;
  readonly onOpenClip: (doc: DocumentSummary) => void;
  readonly onOpenDocActions?: ((doc: DocumentSummary) => void) | undefined;
  readonly onArchive: (doc: DocumentSummary) => void;
  readonly onMove: (doc: DocumentSummary) => void;
  readonly onTrash: (doc: DocumentSummary) => void;
  readonly onSnooze?: ((doc: DocumentSummary) => void) | undefined;
  readonly onUnsnooze?: ((doc: DocumentSummary) => void) | undefined;
}): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const { doc, item, snoozedUntil } = entry;
  const title = resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"));
  const wakeTime = snoozedUntil ? formatInboxSnoozeWakeTime(snoozedUntil, locale) : null;
  const cleanedSubtitle = formatInboxExcerptPreview(doc.excerpt, title);
  const subtitle =
    wakeTime !== null
      ? t("mobile.inbox.snoozedUntil", { time: wakeTime })
      : cleanedSubtitle;
  const meta = buildDocRowMeta({ item, space, locale, kindLabel, theme });

  const leftSwipeActions: MobileSwipeAction[] = [];
  if (!isOperatorReadOnly) {
    if (snoozedUntil === null && onSnooze) {
      leftSwipeActions.push({
        key: "snooze",
        label: t("mobile.inbox.swipeSnooze"),
        tone: "warning",
        testID: `inbox-swipe-snooze-${doc.id}`,
        icon: <ClockCircleIcon size={SWIPE_ACTION_ICON_SIZE} color={theme.colors.warning} />,
        onPress: () => onSnooze(doc),
      });
    }
    leftSwipeActions.push(
      ...getSwipeActionSpecs("inbox", "left").map((spec) =>
        mapInboxSwipeSpec(spec, doc, t, theme, onArchive, onMove, onTrash),
      ),
    );
  }
  const rightSwipeActions = isOperatorReadOnly
    ? []
    : getSwipeActionSpecs("inbox", "right").map((spec) =>
        mapInboxSwipeSpec(spec, doc, t, theme, onArchive, onMove, onTrash),
      );

  let trailing: React.ReactNode;
  if (snoozedUntil !== null && onUnsnooze) {
    trailing = (
      <MobileButton
        testID={`inbox-unsnooze-${doc.id}`}
        size="sm"
        compact
        variant="tonal"
        disabled={Boolean(isOperatorReadOnly)}
        label={t("mobile.inbox.unsnoozeAction")}
        onPress={() => onUnsnooze(doc)}
      />
    );
  } else if (onOpenDocActions && !isOperatorReadOnly) {
    trailing = (
      <Pressable
        testID={`inbox-row-more-${doc.id}`}
        accessibilityRole="button"
        accessibilityLabel={t("mobile.common.moreActions")}
        hitSlop={resolveCompactHitSlop(32, resolveMobileTouchTarget(theme), 6)}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onOpenDocActions(doc);
        }}
        style={({ pressed }) => [styles.moreBtn, { opacity: pressed ? 0.6 : 0.8 }]}
      >
        <MenuDotsIcon size={18} color={theme.colors.statusIconForeground} />
      </Pressable>
    );
  }

  return (
    <MobileRow
      testID={`inbox-row-${doc.id}`}
      density="card"
      inset="screen"
      surface="canvas"
      leading={renderInboxDocumentKindIcon(doc.kind, theme.colors.statusIconForeground)}
      alignLeadingToTop
      title={title}
      subtitle={subtitle}
      meta={meta}
      readingProgress={readingProgress}
      unreadDot={item.isUnread}
      trailing={trailing}
      onPressIn={onPressIn}
      onPress={() => {
        if (DEFAULT_ROW_GESTURE_CONTRACT.tap !== "open_detail") return;
        void triggerSelectionHaptic(hapticsEnabled);
        if (item.isClip) {
          onOpenClip(doc);
        } else {
          router.push(buildMobileDocumentRoutePath(doc.id));
        }
      }}
      leftSwipeActions={leftSwipeActions}
      rightSwipeActions={rightSwipeActions}
    />
  );
}

export function InboxTriageRow({
  entry,
  space,
  spaces,
  kindLabel,
  locale,
  viewerUserId,
  hapticsEnabled,
  isOperatorReadOnly,
  isFocused,
  readingProgress,
  onPressIn,
  onOpenClip,
  onOpenDocActions,
  onArchive,
  onMove,
  onTrash,
  onSnooze,
  onUnsnooze,
  onApproveBinding,
  onAdjustBinding,
  onRejectBinding,
  onUndoBindingApproval,
  onRetryBinding,
  onArchiveBinding,
  onCancelBinding,
  onOpenConflict,
  onOpenDigest,
  onOpenDigestDiff,
  onUndoDigestBatch,
  onOpenCommentReply,
  onOpenTarget,
}: InboxTriageRowProps): React.ReactElement {
  if (entry.kind === "clip") {
    return (
      <InboxDocumentRow
        entry={entry}
        space={space}
        kindLabel={kindLabel}
        locale={locale}
        hapticsEnabled={hapticsEnabled}
        isOperatorReadOnly={isOperatorReadOnly}
        readingProgress={readingProgress}
        onPressIn={onPressIn}
        onOpenClip={onOpenClip}
        onOpenDocActions={onOpenDocActions}
        onArchive={onArchive}
        onMove={onMove}
        onTrash={onTrash}
        onSnooze={onSnooze}
        onUnsnooze={onUnsnooze}
      />
    );
  }

  return (
    <InboxPendingRow
      entry={entry}
      locale={locale}
      viewerUserId={viewerUserId}
      hapticsEnabled={hapticsEnabled}
      spaces={spaces}
      isOperatorReadOnly={isOperatorReadOnly}
      isFocused={isFocused}
      onPressIn={onPressIn}
      onApproveBinding={onApproveBinding}
      onAdjustBinding={onAdjustBinding}
      onRejectBinding={onRejectBinding}
      onUndoBindingApproval={onUndoBindingApproval}
      onRetryBinding={onRetryBinding}
      onArchiveBinding={onArchiveBinding}
      onCancelBinding={onCancelBinding}
      onOpenConflict={onOpenConflict}
      onOpenDigest={onOpenDigest}
      onOpenDigestDiff={onOpenDigestDiff}
      onUndoDigestBatch={onUndoDigestBatch}
      onUnsnooze={onUnsnooze}
      onOpenCommentReply={onOpenCommentReply}
      onOpenTarget={onOpenTarget}
    />
  );
}

const styles = StyleSheet.create({
  spaceDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  moreBtn: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
});
