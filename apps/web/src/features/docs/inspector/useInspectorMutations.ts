import type {
  DocumentId,
  DocumentRecord,
  DocumentRevision,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
  readonly setSelectedRevision: React.Dispatch<React.SetStateAction<DocumentRevision | null>>;
}

export function useInspectorMutations({
  doc,
  docId,
  graphDepth,
  shareExpiry,
  setLinkingMentionKey,
  setSelectedRevision,
}: UseInspectorMutationsOptions) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();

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

  const markReadMutation = useMutation({
    mutationFn: (bindingId: ThreadBindingId) =>
      client.threadBindings.update(bindingId, { unreadResult: false }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: inkadeQueryKeys.threadBindingsPrefix(),
      });
    },
    onError: (err) => inkadeNotifier.error(t("inspector.markReadFailed"), err),
  });

  const unbindMutation = useMutation({
    mutationFn: (bindingId: ThreadBindingId) => client.threadBindings.delete(bindingId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: inkadeQueryKeys.threadBindingsPrefix(),
      });
      inkadeNotifier.success(t("inspector.unboundThread"));
    },
    onError: (err) => inkadeNotifier.error(t("inspector.unbindFailed"), err),
  });

  const restoreMutation = useMutation({
    mutationFn: (version: number) => {
      if (!docId) throw new Error("Missing docId");
      return client.documents.restoreRevision(docId, version);
    },
    onSuccess: (restored) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(restored.id) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(restored.id) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(restored.id) });
      if (doc?.dailyDate) {
        void queryClient.invalidateQueries({
          queryKey: inkadeQueryKeys.dailyOutline(doc.dailyDate),
        });
      }
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
      setSelectedRevision(null);
      inkadeNotifier.success(
        t("inspector.restoredToVersion", { version: restored.version }),
        t("inspector.restoredSnapshotDesc"),
      );
    },
    onError: (err) => inkadeNotifier.error(t("inspector.restoreRevisionFailed"), err),
  });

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
  };
}
