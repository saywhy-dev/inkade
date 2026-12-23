import type { DocumentId, DocumentRecord, UnlinkedMentionItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeMutation } from "@inkade/client-runtime";
import type React from "react";
import { useState } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import { insertWikilinkOnce } from "./inspector/helpers.ts";

export function useLinkMentionMutation({
  doc,
  docId,
  graphDepth = 1,
  setLinkingMentionKey: externalSetLinkingMentionKey,
}: {
  readonly doc: DocumentRecord | null;
  readonly docId: DocumentId | null;
  readonly graphDepth?: 1 | 2 | undefined;
  readonly setLinkingMentionKey?: React.Dispatch<React.SetStateAction<string | null>> | undefined;
}) {
  const { t } = useInkadeTranslation();
  const [internalKey, setInternalKey] = useState<string | null>(null);
  const setLinkingKey = externalSetLinkingMentionKey ?? setInternalKey;

  const mutation = useInkadeMutation<void, UnlinkedMentionItem>(
    {
      mutationFn: async (client, mention) => {
        if (!doc) return;
        // Authoritative pre-write read for direct REST RMW; replicaStore may lag until SSE pull.
        if (mention.nodeId) {
          const nodes = await client.outlineNodes.list(mention.documentId);
          const targetNode = nodes.find((n) => n.id === mention.nodeId);
          if (!targetNode) throw new Error(t("inspector.mentionSourceMissing"));
          const updatedText = insertWikilinkOnce(targetNode.contentMarkdown, doc.title);
          if (!updatedText) throw new Error(t("inspector.mentionTextMissing"));
          await client.outlineNodes.update(targetNode.id, { contentMarkdown: updatedText });
        } else {
          const sourceDoc = await client.documents.get(mention.documentId);
          const updatedMd = insertWikilinkOnce(sourceDoc.contentMarkdown, doc.title);
          if (!updatedMd) throw new Error(t("inspector.mentionTextMissing"));
          await client.documents.update(sourceDoc.id, {
            contentMarkdown: updatedMd,
            expectedVersion: sourceDoc.version,
          });
        }
      },
      onSuccessInvalidate: ({ queryClient }) =>
        docId
          ? [
              queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(docId) }),
              queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.unlinkedMentions(docId) }),
              queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentGraph(docId, graphDepth) }),
            ]
          : [],
    },
    {
      onSuccess: () => {
        setLinkingKey(null);
        inkadeNotifier.success(t("reader.linkedMentionToast"));
      },
      onError: (err) => {
        setLinkingKey(null);
        inkadeNotifier.error(t("reader.linkMentionFailed"), err);
      },
    },
  );

  const handleLinkMention = (mention: UnlinkedMentionItem): void => {
    setLinkingKey(`${mention.documentId}:${mention.nodeId ?? "doc"}`);
    mutation.mutate(mention);
  };

  return {
    linkingMentionKey: internalKey,
    linkMentionMutation: mutation,
    handleLinkMention,
  };
}
