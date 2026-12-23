import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asProjectId,
  asTaskId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  ID_PREFIXES,
  INBOX_TABS,
  isPlainRecord,
  isPrefixedId,
  type AdeThreadBinding,
  type DocumentId,
  type DocumentSummary,
  type EntityCommentId,
  type OutlineNodeId,
} from "@inkade/core";
import { ChatCodeIcon } from "@inkade/ui/icons";
import { useMemo } from "react";
import type { CommandPaletteGroup } from "./CommandPalette.tsx";
import type { CommandNavigateFn, CommandTranslateFn } from "./command-translate-types.ts";

export interface WaitingThreadsGroupParams {
  readonly t: CommandTranslateFn;
  readonly navigate: CommandNavigateFn;
  readonly waitingOnly: boolean;
  readonly textQuery: string;
  readonly waitingBindings: readonly AdeThreadBinding[];
  readonly docById: ReadonlyMap<DocumentId, DocumentSummary>;
}

function extractBindingCommentId(binding: AdeThreadBinding): EntityCommentId | undefined {
  if (!isPlainRecord(binding.anchor)) return undefined;
  let raw: string | null = null;
  if (typeof binding.anchor.commentId === "string") raw = binding.anchor.commentId;
  else if (typeof binding.anchor.comment === "string") raw = binding.anchor.comment;
  if (!raw || !isPrefixedId(ID_PREFIXES.entityComment, raw)) return undefined;
  return asEntityCommentId(raw);
}

function extractBindingNodeId(binding: AdeThreadBinding): OutlineNodeId | undefined {
  if (binding.target.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    return asOutlineNodeId(binding.target.entityId);
  }
  if (isPlainRecord(binding.anchor) && typeof binding.anchor.nodeId === "string") {
    return asOutlineNodeId(binding.anchor.nodeId);
  }
  return undefined;
}

function extractBindingHeading(binding: AdeThreadBinding): string | undefined {
  if (!isPlainRecord(binding.anchor)) return undefined;
  let raw = "";
  if (typeof binding.anchor.headingSlug === "string") raw = binding.anchor.headingSlug;
  else if (typeof binding.anchor.heading === "string") raw = binding.anchor.heading;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed;
}

/** `@waiting` super-command group: the six most recent external sessions that need a human decision. */
export function useWaitingThreadsGroup({
  t,
  navigate,
  waitingOnly,
  textQuery,
  waitingBindings,
  docById,
}: WaitingThreadsGroupParams): CommandPaletteGroup[] {
  return useMemo<CommandPaletteGroup[]>(() => {
    if (!waitingOnly || waitingBindings.length === 0) return [];
    const q = textQuery.toLowerCase();
    const matched = waitingBindings.filter(
      (b) => !q || b.title.toLowerCase().includes(q) || (b.lastSummary?.toLowerCase().includes(q) ?? false),
    );
    if (matched.length === 0) return [];
    return [{
      value: t("command.waitingThreadsGroup"),
      items: matched.slice(0, 6).map((b) => ({
        id: `waiting:${b.id}`,
        entryType: "action",
        label: b.title,
        action: {
          id: `waiting:${b.id}`,
          label: b.title,
          description: b.lastSummary ?? t("command.waitingThreadStatus"),
          shortcut: t("command.waitingThreadStatus"),
          icon: <ChatCodeIcon className="size-4 text-amber-600 dark:text-warning" />,
          alwaysShow: true,
          onSelect: () => {
            const hasPendingApproval = Boolean(
              b.pendingApproval && b.pendingApproval.decision == null,
            );
            const anchorCommentId = extractBindingCommentId(b);
            const anchorNodeId = extractBindingNodeId(b);
            const anchorHeading = extractBindingHeading(b);
            if (b.target.entityType === CORE_ENTITY_TYPES.byKey.Project) {
              if (hasPendingApproval) {
                void navigate({
                  to: "/inbox",
                  search: { tab: INBOX_TABS.byKey.Exceptions, item: `apr:${b.id}` },
                });
                return;
              }
              void navigate({ to: "/projects/$projectId", params: { projectId: asProjectId(b.target.entityId) } });
              return;
            }
            if (b.target.entityType === CORE_ENTITY_TYPES.byKey.Task) {
              void navigate({
                to: "/tasks",
                search: {
                  ...(isPrefixedId(ID_PREFIXES.task, b.target.entityId)
                    ? { taskId: asTaskId(b.target.entityId) }
                    : {}),
                  ...(anchorCommentId ? { commentId: anchorCommentId } : {}),
                },
              });
              return;
            }
            const anchorDocId =
              b.target.entityType === CORE_ENTITY_TYPES.byKey.Document
                ? asDocumentId(b.target.entityId)
                : isPlainRecord(b.anchor) && typeof b.anchor.documentId === "string"
                  ? asDocumentId(b.anchor.documentId)
                  : null;
            if (!anchorDocId) {
              void navigate({
                to: "/inbox",
                search: {
                  tab: INBOX_TABS.byKey.Exceptions,
                  ...(hasPendingApproval ? { item: `apr:${b.id}` } : {}),
                },
              });
              return;
            }
            const doc = docById.get(anchorDocId);
            if (doc?.kind === DOCUMENT_KINDS.byKey.Outline && doc.dailyDate) {
              void navigate({
                to: "/daily/$date",
                params: { date: doc.dailyDate },
                search: anchorNodeId ? { nodeId: anchorNodeId } : {},
              });
            } else {
              void navigate({
                to: "/docs/$docId",
                params: { docId: anchorDocId },
                search: {
                  ...(anchorNodeId ? { nodeId: anchorNodeId } : {}),
                  ...(anchorHeading ? { heading: anchorHeading } : {}),
                  ...(anchorCommentId ? { comment: anchorCommentId } : {}),
                },
              });
            }
          },
        },
      })),
    }];
  }, [docById, navigate, t, textQuery, waitingBindings, waitingOnly]);
}
