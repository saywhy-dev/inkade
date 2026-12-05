import {
  formatDocumentWikilinkTarget,
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient, useInkadeWhoami } from "@inkade/sdk/react";
import { toastManager } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useRef } from "react";
import { useAppNavigation } from "./navigation.ts";
import { inkadeNotifier } from "./notifier.ts";
import { resolveDefaultWritableSpaceId } from "./new-doc-draft.ts";

export interface PromoteOutlineNodeTarget {
  readonly documentId: DocumentId;
  readonly rootNode: OutlineNode;
  readonly subtree: readonly OutlineNode[];
  readonly preferredSpaceId?: SpaceId | undefined;
}

export interface ExtractArticleSelectionPayload {
  readonly sourceDoc: DocumentRecord;
  readonly markdown: string;
  readonly titleHint: string;
  readonly replaceRange?: { readonly from: number; readonly to: number } | undefined;
  readonly onReplaceSourceRange?:
    | ((
        range: { readonly from: number; readonly to: number },
        target: string,
        label: string,
      ) => void)
    | undefined;
}

function stripAppendedWikilinkSuffix(currentMarkdown: string, exactSuffix: string): string {
  if (!exactSuffix) return currentMarkdown;
  if (currentMarkdown.endsWith(exactSuffix)) {
    return currentMarkdown.slice(0, currentMarkdown.length - exactSuffix.length);
  }
  const idx = currentMarkdown.lastIndexOf(exactSuffix);
  if (idx >= 0) {
    return `${currentMarkdown.slice(0, idx)}${currentMarkdown.slice(idx + exactSuffix.length)}`;
  }
  return currentMarkdown;
}

/**
 * Dialog-free single-flight controller for promoting an outline subtree or extracting
 * an article selection into an independent document, paired with concurrent-safe Undo + Open toast.
 */
export function useDocumentSplitAndPromote(spaces: readonly Space[]) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const queryClient = useQueryClient();
  const whoamiQuery = useInkadeWhoami();

  const promoteInFlightRef = useRef(false);
  const extractInFlightRef = useRef(false);
  const opSeqRef = useRef(0);

  const scopeSpaceIds = whoamiQuery.data?.scope?.spaceIds;
  const principalSpaceIds = Array.isArray(scopeSpaceIds) ? scopeSpaceIds : null;

  const defaultTargetSpaceId = useMemo(
    () => resolveDefaultWritableSpaceId(spaces, principalSpaceIds),
    [principalSpaceIds, spaces],
  );

  const invalidateAfterArticleCreate = useCallback(
    async (sourceDocId?: DocumentId) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] }),
        queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "daily"] }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() }),
        ...(sourceDocId
          ? [
              queryClient.invalidateQueries({
                queryKey: inkadeQueryKeys.outlineNodes(sourceDocId),
              }),
              queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(sourceDocId) }),
            ]
          : []),
      ]);
    },
    [queryClient],
  );

  const promoteOutlineNode = useCallback(
    async (target: PromoteOutlineNodeTarget): Promise<DocumentRecord | null> => {
      if (promoteInFlightRef.current) return null;
      promoteInFlightRef.current = true;
      opSeqRef.current += 1;
      const opToken = `promote_${opSeqRef.current}`;

      const targetSpaceId = resolveDefaultWritableSpaceId(
        spaces,
        principalSpaceIds,
        target.preferredSpaceId ?? defaultTargetSpaceId,
      );
      const beforeMarkdown = target.rootNode.contentMarkdown;
      const rawTitle = (target.rootNode.contentText || target.rootNode.contentMarkdown).trim();
      const titleCandidate = rawTitle.slice(0, 120) || t("common.untitled");

      try {
        const res = await client.outlineNodes.promote(target.rootNode.id, {
          documentId: target.documentId,
          targetSpaceId,
          title: titleCandidate,
          keepLinkInNode: true,
        });

        await invalidateAfterArticleCreate(target.documentId);

        const articleTitle = resolveDocumentDisplayTitle(res.article, t("common.untitled"));
        const targetSpace = spaces.find((s) => s.id === res.article.spaceId) ?? null;
        const appendedSuffix =
          res.updatedNode && res.updatedNode.contentMarkdown.startsWith(beforeMarkdown)
            ? res.updatedNode.contentMarkdown.slice(beforeMarkdown.length)
            : "";

        let toastId = "";
        toastId = toastManager.add({
          title: t("document.promoteSuccessTitle", { title: articleTitle }),
          description: (
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs">
              {targetSpace ? <span>{targetSpace.name}</span> : null}
              <button
                className="cursor-pointer font-medium text-primary underline-offset-2 hover:underline"
                data-op-token={opToken}
                onClick={() => {
                  if (toastId) toastManager.close(toastId);
                  navigation.openDocument(res.article.id);
                }}
                type="button"
              >
                {t("document.promoteOpenAction")}
              </button>
            </div>
          ),
          type: "info",
          timeout: 6500,
          actionProps: {
            children: t("document.promoteUndoAction"),
            onClick: () => {
              if (toastId) toastManager.close(toastId);
              void (async () => {
                try {
                  const latestNodes = await client.outlineNodes.list(target.documentId);
                  const liveNode = latestNodes.find((n) => n.id === target.rootNode.id);
                  if (liveNode) {
                    const revertedMarkdown =
                      res.updatedNode && liveNode.contentMarkdown === res.updatedNode.contentMarkdown
                        ? beforeMarkdown
                        : stripAppendedWikilinkSuffix(liveNode.contentMarkdown, appendedSuffix);
                    if (revertedMarkdown !== liveNode.contentMarkdown) {
                      await client.outlineNodes.update(liveNode.id, {
                        contentMarkdown: revertedMarkdown,
                      });
                    }
                  }
                  await client.documents.trash(res.article.id);
                  await invalidateAfterArticleCreate(target.documentId);
                  inkadeNotifier.success(t("document.promoteUndoneToast"));
                } catch (err) {
                  inkadeNotifier.error(t("document.promoteUndoFailed"), err);
                }
              })();
            },
          },
        });

        return res.article;
      } catch (err) {
        inkadeNotifier.error(t("document.promoteFailed"), err);
        return null;
      } finally {
        promoteInFlightRef.current = false;
      }
    },
    [
      client.documents,
      client.outlineNodes,
      defaultTargetSpaceId,
      invalidateAfterArticleCreate,
      navigation,
      principalSpaceIds,
      spaces,
      t,
    ],
  );

  const extractArticleSelectionToDoc = useCallback(
    async (payload: ExtractArticleSelectionPayload): Promise<DocumentRecord | null> => {
      if (extractInFlightRef.current) return null;
      const body = payload.markdown.trim();
      if (!body) return null;
      extractInFlightRef.current = true;
      const cleanTitle = payload.titleHint.trim().slice(0, 120) || t("common.untitled");
      const targetSpaceId = resolveDefaultWritableSpaceId(
        spaces,
        principalSpaceIds,
        payload.sourceDoc.spaceId,
      );

      try {
        const created = await client.documents.create({
          spaceId: targetSpaceId,
          kind: "article",
          title: cleanTitle,
          contentMarkdown: `# ${cleanTitle}\n\n${body}`,
        });

        if (payload.replaceRange && payload.onReplaceSourceRange) {
          payload.onReplaceSourceRange(
            payload.replaceRange,
            formatDocumentWikilinkTarget(created),
            resolveDocumentDisplayTitle(created, cleanTitle),
          );
        }

        await invalidateAfterArticleCreate(payload.sourceDoc.id);

        const displayTitle = resolveDocumentDisplayTitle(created, cleanTitle);
        let toastId = "";
        toastId = toastManager.add({
          title: t("document.extractSuccessTitle", { title: displayTitle }),
          description: (
            <button
              className="mt-0.5 cursor-pointer text-xs font-medium text-primary underline-offset-2 hover:underline"
              onClick={() => {
                if (toastId) toastManager.close(toastId);
                navigation.openDocument(created.id);
              }}
              type="button"
            >
              {t("document.promoteOpenAction")}
            </button>
          ),
          type: "info",
          timeout: 6500,
          actionProps: {
            children: t("document.promoteUndoAction"),
            onClick: () => {
              if (toastId) toastManager.close(toastId);
              void (async () => {
                try {
                  await client.documents.trash(created.id);
                  await invalidateAfterArticleCreate(payload.sourceDoc.id);
                  inkadeNotifier.success(t("document.promoteUndoneToast"));
                } catch (err) {
                  inkadeNotifier.error(t("document.promoteUndoFailed"), err);
                }
              })();
            },
          },
        });

        return created;
      } catch (err) {
        inkadeNotifier.error(t("document.extractFailed"), err);
        return null;
      } finally {
        extractInFlightRef.current = false;
      }
    },
    [
      client.documents,
      invalidateAfterArticleCreate,
      navigation,
      principalSpaceIds,
      spaces,
      t,
    ],
  );

  return {
    promoteOutlineNode,
    extractArticleSelectionToDoc,
  };
}
