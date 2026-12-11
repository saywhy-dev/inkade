import {
  todayLocalDateString,
  type ContextPack,
  type DocumentId,
  type EntityCommentId,
  type EntityCommentListItem,
  type SavedView,
  type SavedViewFilter,
  type SpaceId,
  type UploadPdfWorkspaceResult,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeMutation, useLocalFirstDailyAppend } from "@inkade/sdk/react";
import { inkadeNotifier } from "../../shell/notifier.ts";

export interface SaveContextPackInput {
  readonly name: string;
  readonly docIds: readonly DocumentId[];
}

export function useSaveContextPackMutation(onAfterSave?: () => void) {
  const { t } = useInkadeTranslation();

  return useInkadeMutation<ContextPack, SaveContextPackInput>(
    {
      mutationFn: (client, { name, docIds }) =>
        client.contextPacks.create({
          name,
          description: t("library.bulkSaveContextPackDesc", { count: docIds.length }),
          rules: {
            pinnedEntities: docIds.map((entityId) => ({ entityType: "document" as const, entityId })),
            excludeSystem: true,
          },
        }),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.contextPackChanged(queryClient),
    },
    {
      onSuccess: (created) => {
        inkadeNotifier.success(t("library.bulkSavedContextPackToast", { slug: created.slug }));
        onAfterSave?.();
      },
      onError: (err) => inkadeNotifier.error(t("connect.packSaveFailedToast"), err),
    },
  );
}

export function useUploadLibraryPdfMutation(onOpened: (docId: DocumentId) => void) {
  const { t } = useInkadeTranslation();

  return useInkadeMutation<
    UploadPdfWorkspaceResult,
    { readonly file: File; readonly spaceId?: SpaceId | undefined }
  >(
    {
      mutationFn: (client, { file, spaceId }) =>
        client.pdf.upload({
          file,
          filename: file.name,
          ...(spaceId ? { spaceId } : {}),
        }),
      onSuccessInvalidate: ({ data, queryClient }) => [
        ...inkadeInvalidations.documentChanged(queryClient, {
          documentId: data.document.id,
          kind: data.document.kind,
        }),
        ...inkadeInvalidations.pdfAssetChanged(queryClient, {
          assetId: data.asset.id,
          documentId: data.document.id,
        }),
      ],
    },
    {
      onSuccess: (res) => {
        inkadeNotifier.success(t("pdfStudy.uploadPdfSuccessToast", { pages: res.asset.pageCount }));
        onOpened(res.document.id);
      },
      onError: (err) => inkadeNotifier.error(t("pdfStudy.uploadPdfFailedToast"), err),
    },
  );
}

export function useQuoteCommentToDailyMutation() {
  const { t } = useInkadeTranslation();
  const dailyAppend = useLocalFirstDailyAppend();

  return useInkadeMutation<
    { readonly today: string; readonly commentId: EntityCommentId },
    EntityCommentListItem
  >(
    {
      mutationFn: async (_client, item) => {
        const today = todayLocalDateString();
        const quote = item.anchor?.quote?.trim() ?? "";
        const note = item.bodyMarkdown.trim();
        const targetLabel = item.targetTitle?.trim() || item.targetId;
        const refLabel = item.targetType === "document" ? `[[${targetLabel}]]` : targetLabel;
        const quoteLine = quote ? `> ${quote}\n` : "";
        const markdown = `${quoteLine}— ${refLabel}${note ? `\n\n${note}` : ""}`;
        await dailyAppend.mutateAsync({
          date: today,
          input: {
            parentNodeId: null,
            contentMarkdown: markdown,
          },
        });
        return { today, commentId: item.id };
      },
    },
    {
      networkMode: "always",
      onSuccess: ({ today }) => {
        inkadeNotifier.success(t("document.excerptedToDaily"), today);
      },
      onError: (err) => inkadeNotifier.error(t("document.excerptFailed"), err),
    },
  );
}

export function useSaveBoardViewMutation() {
  const { t } = useInkadeTranslation();

  return useInkadeMutation<
    SavedView,
    {
      readonly groupLabel: string;
      readonly groupByField: string;
      readonly filter: SavedViewFilter;
    }
  >(
    {
      mutationFn: (client, { groupLabel, groupByField, filter }) =>
        client.savedViews.create({
          name: t("board.saveAsViewName", { field: groupLabel }),
          icon: "KanbanSquare",
          displayMode: "board",
          groupByField,
          filter,
        }),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.savedViewChanged(queryClient),
    },
    {
      onSuccess: (created) => {
        inkadeNotifier.success(t("nav.savedViewCreated"), created.name);
      },
      onError: (err) => inkadeNotifier.error(t("nav.savedViewCreateFailed"), err),
    },
  );
}
