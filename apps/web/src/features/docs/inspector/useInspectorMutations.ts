import type {
  AdeThreadBinding,
  DocumentId,
  DocumentRecord,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeMutation, useLocalFirstPatchDocumentMeta } from "@inkade/sdk/react";
import type React from "react";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { useDocumentMetaMutations } from "../useDocumentMetaMutations.ts";
import { useLinkMentionMutation } from "../useLinkMentionMutation.ts";
import type { ShareExpiryPreset } from "./helpers.ts";

export interface UseInspectorMutationsOptions {
  readonly doc: DocumentRecord | null;
  readonly docId: DocumentId | null;
  readonly graphDepth: 1 | 2;
  readonly shareExpiry: ShareExpiryPreset;
  readonly setLinkingMentionKey: React.Dispatch<React.SetStateAction<string | null>>;
}

export function useInspectorMutations({
  doc,
  docId,
  graphDepth,
  shareExpiry,
  setLinkingMentionKey,
}: UseInspectorMutationsOptions) {
  const { t } = useInkadeTranslation();

  const {
    updatePropsMutation,
    updateTagsMutation,
    moveSpaceMutation,
    quickShareMutation: createShareMutation,
    revokeShareLinkMutation: revokeShareMutation,
  } = useDocumentMetaMutations({
    t,
    documentId: docId ?? undefined,
    shareExpiry,
  });

  const markReadMutation = useInkadeMutation<AdeThreadBinding, ThreadBindingId>(
    {
      mutationFn: (client, bindingId) => client.threadBindings.update(bindingId, { unreadResult: false }),
      onSuccessInvalidate: ({ queryClient }) => [
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.threadBindingsPrefix() }),
      ],
    },
    { onError: (err) => inkadeNotifier.error(t("inspector.markReadFailed"), err) },
  );

  const unbindMutation = useInkadeMutation<unknown, ThreadBindingId>(
    {
      mutationFn: (client, bindingId) => client.threadBindings.delete(bindingId),
      onSuccessInvalidate: ({ queryClient }) => [
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.threadBindingsPrefix() }),
      ],
    },
    {
      onSuccess: () => inkadeNotifier.success(t("inspector.unboundThread")),
      onError: (err) => inkadeNotifier.error(t("inspector.unbindFailed"), err),
    },
  );

  const restoreMutation = useInkadeMutation<DocumentRecord, number>(
    {
      mutationFn: (client, version) => {
        if (!docId) return Promise.reject(new Error("Missing docId"));
        return client.documents.restoreRevision(docId, version);
      },
      onSuccessInvalidate: ({ data: restored, queryClient }) => [
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(restored.id) }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(restored.id) }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(restored.id) }),
        ...(doc?.dailyDate
          ? [queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(doc.dailyDate) })]
          : []),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() }),
      ],
    },
    {
      onSuccess: (restored) => {
        inkadeNotifier.success(
          t("inspector.restoredToVersion", { version: restored.version }),
          t("inspector.restoredSnapshotDesc"),
        );
      },
      onError: (err) => inkadeNotifier.error(t("inspector.restoreRevisionFailed"), err),
    },
  );

  const patchDocMeta = useLocalFirstPatchDocumentMeta();
  const saveTriageNoteMutation = useInkadeMutation<
    { readonly id: DocumentId },
    { readonly docId: DocumentId; readonly noteMarkdown: string | null }
  >(
    {
      mutationFn: async (_client, v) => {
        await patchDocMeta.mutateAsync({
          documentId: v.docId,
          triagePatch: { noteMarkdown: v.noteMarkdown },
        });
        return { id: v.docId };
      },
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("inbox.triageNoteSavedToast")),
      onError: (err) => inkadeNotifier.error(t("inbox.triageNoteFailed"), err),
    },
  );

  const { linkMentionMutation } = useLinkMentionMutation({
    doc,
    docId,
    graphDepth,
    setLinkingMentionKey,
  });

  return {
    updatePropsMutation,
    updateTagsMutation,
    moveSpaceMutation,
    markReadMutation,
    unbindMutation,
    restoreMutation,
    linkMentionMutation,
    createShareMutation,
    revokeShareMutation,
    saveTriageNoteMutation,
  };
}
