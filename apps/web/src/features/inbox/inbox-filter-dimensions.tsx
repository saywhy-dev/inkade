import { CAPTURE_ORIGIN_GROUPS, DOCUMENT_KINDS, type DocumentKind, type Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { SpaceIcon } from "@inkade/ui";
import { ClockIcon, FolderKanbanIcon, InboxIcon, MailIcon, SmartphoneIcon, TagIcon } from "@inkade/ui/icons";
import { useMemo } from "react";
import type { FilterDimensionDefinition } from "../shell/UnifiedFilterBuilder.tsx";
import { CAPTURE_ORIGIN_GROUP_LABEL_KEYS } from "./inbox-capture-source.ts";
import {
  INBOX_CATEGORY_VALUES,
  INBOX_READ_VALUE,
  INBOX_RULE_CATEGORY,
  INBOX_RULE_KIND,
  INBOX_RULE_ORIGIN,
  INBOX_RULE_SPACE,
  INBOX_RULE_STALE,
  INBOX_RULE_UNREAD,
  INBOX_STALE_14D_VALUE,
  INBOX_UNREAD_VALUE,
} from "./inbox-filter-rules.ts";

const CATEGORY_LABEL_KEYS = {
  blocking_question: "inbox.kindBlockingQuestion",
  conflict: "inbox.kindConflict",
  failed: "inbox.kindFailed",
  briefing_failed: "inbox.kindBriefingFailed",
  completed: "inbox.kindCompleted",
  attention: "inbox.kindAttention",
  digest: "inbox.kindDigest",
  comment_reply: "inbox.kindCommentReply",
  clip: "inbox.kindClip",
} as const satisfies Record<(typeof INBOX_CATEGORY_VALUES)[number], string>;

const INBOX_KIND_VALUES: readonly DocumentKind[] = [
  DOCUMENT_KINDS.byKey.Article,
  DOCUMENT_KINDS.byKey.Clip,
  DOCUMENT_KINDS.byKey.Outline,
];

/** Linear-parity Inbox filter surface: unread state, Space, document kind, and category. */
export function useInboxFilterDimensions(
  spaces: readonly Space[],
  kindLabels: Readonly<Record<DocumentKind, string>>,
): readonly FilterDimensionDefinition[] {
  const { t } = useInkadeTranslation();

  return useMemo<readonly FilterDimensionDefinition[]>(
    () => [
      {
        id: INBOX_RULE_UNREAD,
        label: t("inbox.dimensionUnread"),
        icon: <MailIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: [
          { value: INBOX_UNREAD_VALUE, label: t("inbox.dimensionUnread") },
          { value: INBOX_READ_VALUE, label: t("inbox.dimensionRead") },
        ],
      },
      {
        id: INBOX_RULE_SPACE,
        label: t("library.dimensionSpace"),
        icon: <FolderKanbanIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: spaces
          .filter((space) => space.archivedAt === null)
          .map((space) => ({
            value: space.id,
            label: space.name,
            icon: <SpaceIcon color={space.color} icon={space.icon} size="xs" />,
          })),
      },
      {
        id: INBOX_RULE_KIND,
        label: t("library.dimensionKind"),
        icon: <TagIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: INBOX_KIND_VALUES.map((kind) => ({ value: kind, label: kindLabels[kind] })),
      },
      {
        id: INBOX_RULE_CATEGORY,
        label: t("inbox.dimensionCategory"),
        icon: <InboxIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: INBOX_CATEGORY_VALUES.map((value) => ({
          value,
          label: t(CATEGORY_LABEL_KEYS[value]),
        })),
      },
      {
        id: INBOX_RULE_ORIGIN,
        label: t("inbox.dimensionOrigin"),
        icon: <SmartphoneIcon className="size-3.5" />,
        multiple: true,
        allowExclude: true,
        options: CAPTURE_ORIGIN_GROUPS.values.map((group) => ({
          value: group,
          label: t(CAPTURE_ORIGIN_GROUP_LABEL_KEYS[group]),
        })),
      },
      {
        id: INBOX_RULE_STALE,
        label: t("inbox.dimensionStale"),
        icon: <ClockIcon className="size-3.5" />,
        multiple: false,
        allowExclude: true,
        options: [
          { value: INBOX_STALE_14D_VALUE, label: t("inbox.staleOlderThan14Days") },
        ],
      },
    ],
    [kindLabels, spaces, t],
  );
}
