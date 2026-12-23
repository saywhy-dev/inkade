import { invalidateQueryKey } from "../../lib/query-invalidation.ts";
import {
  asSpaceId,
  asTaskId,
  type DocumentId,
  type DocumentRecord,
  type EntityCommentId,
  type EntityCommentRecord,
  type SpaceId,
  AI_REWRITE_ACTIONS,
  CORE_ENTITY_TYPES,
  ENTITY_LINK_RELATION_KINDS,
} from "@inkade/core";
import type { BatchSendCommentsMode } from "@inkade/editor/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeMutation, useLocalFirstTaskMutations } from "@inkade/client-runtime";
import type React from "react";
import { inkadeNotifier } from "../shell/notifier.ts";

export interface BatchSendPayload {
  readonly targetDocId: DocumentId;
  readonly commentIds: readonly EntityCommentId[];
  readonly mode: BatchSendCommentsMode;
}

export interface BatchSendResult {
  readonly mode: BatchSendCommentsMode;
  readonly documentId: DocumentId;
  readonly matchedCommentIds: readonly EntityCommentId[];
  readonly updatedDocument?: DocumentRecord | undefined;
  readonly deliveryTarget: "bound_session" | "unowned";
}

function isBatchRevisionConflictError(err: unknown): boolean {
  if (typeof err === "object" && err !== null && "status" in err) {
    return Reflect.get(err, "status") === 409;
  }
  return err instanceof Error && /409|conflict|version/i.test(err.message);
}

export function useCommentBatchSendMutation(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  setShowAgentDiff: React.Dispatch<React.SetStateAction<boolean>> | undefined,
  onBatchRevisionReady:
    | ((input: {
        readonly updatedDocument: DocumentRecord;
        readonly matchedCommentIds: readonly EntityCommentId[];
      }) => void)
    | undefined,
  flushPendingLocalComments: () => Promise<void>,
) {
  return useInkadeMutation<BatchSendResult, BatchSendPayload>(
    {
      mutationFn: async (client, payload) => {
        await flushPendingLocalComments();
        if (payload.mode === "agent_dispatch") {
          const results = await Promise.all(
            payload.commentIds.map((commentId) => client.comments.dispatch(commentId, {})),
          );
          const hasWokenTarget = results.some((r) => Boolean(r.wakeEvent?.bindingId || r.binding));
          return {
            mode: "agent_dispatch",
            documentId: payload.targetDocId,
            matchedCommentIds: [...payload.commentIds],
            deliveryTarget: hasWokenTarget ? "bound_session" : "unowned",
          };
        }

        const [doc, allComments] = await Promise.all([
          client.documents.get(payload.targetDocId),
          client.comments.list({ targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: payload.targetDocId, limit: 200 }),
        ]);
        const selectedSet = new Set(payload.commentIds);
        const matched = allComments.filter((c) => selectedSet.has(c.id));
        const reviewBrief = matched
          .map((c, idx) => {
            const quote = c.anchor?.quote?.trim();
            const note = c.bodyMarkdown.trim();
            return `${idx + 1}. ${quote ? `Quote: "${quote}"` : "Document note"}${note ? ` — Instruction: ${note}` : ""}`;
          })
          .join("\n");
        const rewritten = await client.ai.rewriteStream({
          documentId: doc.id,
          docTitle: doc.title,
          action: AI_REWRITE_ACTIONS.byKey.Custom,
          prompt: `Apply these marginalia review notes cleanly to the document:\n${reviewBrief}`,
          selectedText: doc.contentMarkdown,
        });
        const updatedDocument = await client.documents.update(doc.id, {
          contentMarkdown: rewritten,
          expectedVersion: doc.version,
          changeSummary: t("document.batchAiReviseReadyToast", { count: payload.commentIds.length }),
        });
        return {
          mode: "ai_rewrite",
          documentId: doc.id,
          matchedCommentIds: [...payload.commentIds],
          updatedDocument,
          deliveryTarget: "bound_session",
        };
      },
      onSuccessInvalidate: ({ data: result, queryClient }) => {
        const tasks: unknown[] = [
          ...inkadeInvalidations.entityCommentChanged(queryClient, {
            targetType: CORE_ENTITY_TYPES.byKey.Document,
            targetId: result.documentId,
          }),
        ];
        if (result.mode === "ai_rewrite" && result.updatedDocument) {
          queryClient.setQueryData(inkadeQueryKeys.document(result.documentId), result.updatedDocument);
          tasks.push(invalidateQueryKey(queryClient, inkadeQueryKeys.revisions(result.documentId)));
        }
        return tasks;
      },
    },
    {
      onSuccess: (result) => {
        if (result.mode === "ai_rewrite" && result.updatedDocument) {
          onBatchRevisionReady?.({
            updatedDocument: result.updatedDocument,
            matchedCommentIds: result.matchedCommentIds,
          });
          setShowAgentDiff?.(true);
          inkadeNotifier.success(t("document.batchAiReviseReadyToast", { count: result.matchedCommentIds.length }));
          return;
        }
        inkadeNotifier.success(
          result.deliveryTarget === "unowned"
            ? t("document.batchSentToAgentUnownedToast", { count: result.matchedCommentIds.length })
            : t("document.batchSentToAgentBoundToast", { count: result.matchedCommentIds.length }),
        );
      },
      onError: (err) => {
        if (isBatchRevisionConflictError(err)) {
          inkadeNotifier.error(t("editor.batchReviseVersionConflict"), err);
          return;
        }
        inkadeNotifier.error(t("document.batchSendFailedToast"), err);
      },
    },
  );
}

export function useCommentTaskMutations(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  documentId?: DocumentId,
  defaultSpaceId?: SpaceId,
) {
  const localTasks = useLocalFirstTaskMutations();

  const convertCommentToTaskMutation = useInkadeMutation(
    {
      mutationFn: async (
        _client,
        payload: { readonly comment: EntityCommentRecord; readonly spaceId?: SpaceId | undefined },
      ) => {
        if (!documentId) throw new Error("Missing documentId");
        const quoteText = payload.comment.anchor?.quote?.trim() ?? "";
        const title = (payload.comment.bodyMarkdown.trim() || quoteText || t("common.untitled")).slice(0, 200);
        const sourceSpaceId = payload.comment.spaceId ?? defaultSpaceId ?? null;
        const resolvedSpaceId = payload.spaceId ?? payload.comment.spaceId ?? defaultSpaceId ?? asSpaceId("spc_research");
        return localTasks.promoteChecklistWithLink.mutateAsync({
          sourceDocumentId: documentId,
          sourceSpaceId,
          fallbackTitle: t("common.untitled"),
          relationKind: ENTITY_LINK_RELATION_KINDS.byKey.DerivedFrom,
          anchor: {
            ...(quoteText ? { quote: quoteText } : {}),
            blockKey: payload.comment.id,
          },
          input: {
            spaceId: resolvedSpaceId,
            title,
            ...(quoteText ? { descriptionMarkdown: `> ${quoteText}` } : {}),
            parseQuickSyntax: false,
          },
        });
      },
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("document.linkedTaskCreated")),
      onError: (err) => inkadeNotifier.error(t("composer.taskCreateFailed"), err),
    },
  );

  const toggleLinkedTaskMutation = useInkadeMutation(
    {
      mutationFn: (_client, payload: { readonly taskId: string; readonly nextChecked: boolean }) =>
        localTasks.complete.mutateAsync({
          taskId: asTaskId(payload.taskId),
          completed: payload.nextChecked,
        }),
    },
    {
      networkMode: "always",
      onError: (err) => inkadeNotifier.error(t("tasks.toggleFailed"), err),
    },
  );

  return { convertCommentToTaskMutation, toggleLinkedTaskMutation };
}
