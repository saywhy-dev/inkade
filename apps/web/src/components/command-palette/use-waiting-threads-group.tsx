import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asTaskId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  ID_PREFIXES,
  isPlainRecord,
  isPrefixedId,
  type AdeThreadBinding,
  type DocumentId,
  type DocumentSummary,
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
            if (b.target.entityType === CORE_ENTITY_TYPES.byKey.Project) {
              void navigate({ to: "/projects/$projectId", params: { projectId: asProjectId(b.target.entityId) } });
              return;
            }
            if (b.target.entityType === CORE_ENTITY_TYPES.byKey.Task) {
              void navigate({
                to: "/tasks",
                search: isPrefixedId(ID_PREFIXES.task, b.target.entityId)
                  ? { taskId: asTaskId(b.target.entityId) }
                  : {},
              });
              return;
            }
            const anchorDocId =
              b.target.entityType === CORE_ENTITY_TYPES.byKey.Document
                ? asDocumentId(b.target.entityId)
                : isPlainRecord(b.anchor) && typeof b.anchor.documentId === "string"
                  ? asDocumentId(b.anchor.documentId)
                  : null;
            const anchorNodeId =
              b.target.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode
                ? asOutlineNodeId(b.target.entityId)
                : isPlainRecord(b.anchor) && typeof b.anchor.nodeId === "string"
                  ? asOutlineNodeId(b.anchor.nodeId)
                  : undefined;
            if (!anchorDocId) {
              void navigate({ to: "/inbox" });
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
              void navigate({ to: "/docs/$docId", params: { docId: anchorDocId } });
            }
          },
        },
      })),
    }];
  }, [docById, navigate, t, textQuery, waitingBindings, waitingOnly]);
}
