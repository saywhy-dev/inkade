import {
  DOCUMENT_HANDOFF_ACTIONS,
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentSummary,
  type HandoffDocumentInput,
  type HandoffDocumentResponse,
  type SpaceId,
  SYNC_LIFECYCLE_TRANSITIONS,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { invalidateQueryKey, invalidateQueryKeys } from "../../lib/query-invalidation.ts";
import { inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import {
  useInkadeMutation,
  useLocalFirstPatchDocumentMeta,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import { notifyWithUndo, useBoundItemMutation } from "./inbox-mutation-helpers.ts";
import type { InboxTriageMutationsOptions, TriageHelpers } from "./useInboxTriageMutations.ts";

interface InboxHandoffMutationArgs {
  readonly doc: DocumentSummary;
  readonly input: HandoffDocumentInput;
  readonly itemId?: string | undefined;
}

type InboxHandoffMutationVars = {
  readonly doc: DocumentSummary;
  readonly input: HandoffDocumentInput;
  readonly itemId: string;
};

interface InboxHandoffResult {
  readonly response: HandoffDocumentResponse;
  readonly originalDoc: DocumentSummary;
}

function buildHandoffIdempotencyKey(v: InboxHandoffMutationVars): string {
  return [
    v.doc.id,
    v.input.action,
    v.input.targetSpaceId ?? "",
    v.input.targetProjectId ?? "",
    v.input.targetOutlineDocumentId ?? "",
  ].join(":");
}

async function undoMoveToTargetHandoff(params: {
  readonly client: InkadeClient;
  readonly res: HandoffDocumentResponse;
  readonly originalDoc: DocumentSummary;
  readonly patchDocMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
}): Promise<void> {
  const { client, res, originalDoc, patchDocMeta } = params;
  if (res.projectLink) {
    await client.links.delete(res.projectLink.id);
  }
  await patchDocMeta.mutateAsync({
    documentId: originalDoc.id,
    spaceId: originalDoc.spaceId,
    triagePatch: { archived: originalDoc.triage?.archived ?? false },
    expectedVersion: res.sourceDocument.version,
  });
}

async function undoConvertToArticleHandoff(params: {
  readonly client: InkadeClient;
  readonly res: HandoffDocumentResponse;
  readonly originalDoc: DocumentSummary;
  readonly trashRestore: ReturnType<typeof useLocalFirstTrashRestoreDocument>;
}): Promise<void> {
  const { client, res, originalDoc, trashRestore } = params;
  if (res.sourceLink) {
    await client.links.delete(res.sourceLink.id);
  }
  if (res.projectLink) {
    await client.links.delete(res.projectLink.id);
  }
  if (res.targetDocument) {
    await trashRestore.mutateAsync({ documentId: res.targetDocument.id, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash });
  }
  await trashRestore.mutateAsync({ documentId: originalDoc.id, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore });
}

async function undoAppendToOutlineHandoff(params: {
  readonly client: InkadeClient;
  readonly res: HandoffDocumentResponse;
  readonly originalDoc: DocumentSummary;
  readonly patchDocMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
}): Promise<void> {
  const { client, res, originalDoc, patchDocMeta } = params;
  if (res.projectLink) {
    await client.links.delete(res.projectLink.id);
  }
  if (res.sourceLink) {
    await client.links.delete(res.sourceLink.id);
  }
  if (res.createdNode) {
    await client.outlineNodes.delete(res.createdNode.id);
  }
  if (res.sourceDocument.version !== originalDoc.version || res.sourceDocument.triage?.archived) {
    await patchDocMeta.mutateAsync({
      documentId: originalDoc.id,
      triagePatch: { archived: originalDoc.triage?.archived ?? false },
      expectedVersion: res.sourceDocument.version,
    });
  }
}

function resolveSpaceLabel(
  ctx: InboxTriageMutationsOptions,
  spaceId: SpaceId | undefined,
): string {
  if (!spaceId) return "";
  return ctx.spaces.find((s) => s.id === spaceId)?.name ?? spaceId;
}

function buildHandoffSuccessMessage(params: {
  readonly response: HandoffDocumentResponse;
  readonly originalDoc: DocumentSummary;
  readonly ctx: InboxTriageMutationsOptions;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): string {
  const { response, originalDoc, ctx, t } = params;
  const docTitle = resolveDocumentDisplayTitle(originalDoc, t("common.untitled"));
  if (response.action === DOCUMENT_HANDOFF_ACTIONS.byKey.MoveToTarget) {
    const spaceLabel = resolveSpaceLabel(ctx, response.sourceDocument.spaceId);
    return t("inbox.handoffMovedToast", { title: docTitle, target: spaceLabel });
  }
  if (response.action === DOCUMENT_HANDOFF_ACTIONS.byKey.ConvertToArticle) {
    return t("inbox.handoffConvertedToast", { title: docTitle });
  }
  const outlineTitle = response.targetDocument
    ? resolveDocumentDisplayTitle(response.targetDocument, t("common.untitled"))
    : t("common.untitled");
  return t("inbox.handoffAppendedToast", { title: docTitle, outline: outlineTitle });
}

/**
 * Provides one-click X4 document handoff (`move_to_target`, `convert_to_article`,
 * `append_to_outline`) backed by server `CommandPipeline` + 6-mouth scope checks,
 * in-flight idempotency deduplication, and reversible undo semantics.
 */
export function useInboxHandoffMutation(
  ctx: InboxTriageMutationsOptions,
  helpers: TriageHelpers,
) {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const patchDocMeta = useLocalFirstPatchDocumentMeta();
  const trashRestore = useLocalFirstTrashRestoreDocument();
  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const clientRef = useRef<InkadeClient | null>(null);
  const {
    advanceSelectionIfActive,
    animateTriageExit,
    invalidateAllTriageQueries,
    resolveDocItemId,
    setSelectedItemId,
  } = helpers;

  const invalidateHandoffQueries = useCallback(
    (sourceId: DocumentId, targetId?: DocumentId) => {
      invalidateAllTriageQueries(sourceId);
      if (targetId) {
        void invalidateQueryKeys(queryClient, [
          inkadeQueryKeys.document(targetId),
          inkadeQueryKeys.outlineNodes(targetId),
        ]);
      }
      void invalidateQueryKey(queryClient, inkadeQueryKeys.projectsPrefix());
    },
    [invalidateAllTriageQueries, queryClient],
  );

  const handoffBase = useInkadeMutation<InboxHandoffResult, InboxHandoffMutationVars>(
    {
      mutationFn: async (client, v) => {
        clientRef.current = client;
        const key = buildHandoffIdempotencyKey(v);
        if (inFlightKeysRef.current.has(key)) {
          throw new Error(t("inbox.handoffFailed"));
        }
        inFlightKeysRef.current.add(key);
        try {
          const response = await client.documents.handoff(v.doc.id, {
            ...v.input,
            expectedVersion: v.input.expectedVersion ?? v.doc.version,
          });
          return { response, originalDoc: v.doc };
        } finally {
          inFlightKeysRef.current.delete(key);
        }
      },
    },
    {
      networkMode: "always",
      onSuccess: ({ response, originalDoc }, v) => {
        const docTitle = resolveDocumentDisplayTitle(originalDoc, t("common.untitled"));
        advanceSelectionIfActive(v.itemId);
        animateTriageExit(v.itemId, originalDoc.id, { skipInvalidate: Boolean(syncCtx?.engine) });
        invalidateHandoffQueries(originalDoc.id, response.targetDocument?.id);

        const successTitle = buildHandoffSuccessMessage({ response, originalDoc, ctx, t });
        let undone = false;
        const handleUndo = async (): Promise<void> => {
          if (undone) return;
          const activeClient = clientRef.current;
          if (!activeClient) {
            inkadeNotifier.error(t("inbox.handoffUndoFailed"));
            return;
          }
          undone = true;
          try {
            if (response.action === DOCUMENT_HANDOFF_ACTIONS.byKey.MoveToTarget) {
              await undoMoveToTargetHandoff({
                client: activeClient,
                res: response,
                originalDoc,
                patchDocMeta,
              });
            } else if (response.action === DOCUMENT_HANDOFF_ACTIONS.byKey.ConvertToArticle) {
              await undoConvertToArticleHandoff({
                client: activeClient,
                res: response,
                originalDoc,
                trashRestore,
              });
            } else {
              await undoAppendToOutlineHandoff({
                client: activeClient,
                res: response,
                originalDoc,
                patchDocMeta,
              });
            }
            invalidateHandoffQueries(originalDoc.id, response.targetDocument?.id);
            setSelectedItemId(v.itemId);
            inkadeNotifier.success(t("inbox.handoffUndoneToast", { title: docTitle }));
          } catch (undoErr) {
            undone = false;
            inkadeNotifier.error(t("inbox.handoffUndoFailed"), undoErr);
          }
        };

        notifyWithUndo(successTitle, handleUndo);
      },
      onError: (err) => inkadeNotifier.error(t("inbox.handoffFailed"), err),
    },
  );

  const resolveVars = useCallback(
    (v: InboxHandoffMutationArgs): InboxHandoffMutationVars => ({
      ...v,
      itemId: v.itemId ?? resolveDocItemId(v.doc.id, "clip"),
    }),
    [resolveDocItemId],
  );

  return useBoundItemMutation(handoffBase, resolveVars);
}
