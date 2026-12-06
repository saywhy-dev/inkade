import {
  todayLocalDateString,
  type DocumentId,
  type HighlightId,
  type SavedViewFilter,
  type SpaceId,
  type WorkspaceHighlightItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { inkadeNotifier } from "../../shell/notifier.ts";

export interface SaveContextPackInput {
  readonly name: string;
  readonly docIds: readonly DocumentId[];
}

export function useSaveContextPackMutation(onAfterSave?: () => void) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ name, docIds }: SaveContextPackInput) =>
      client.contextPacks.create({
        name,
        description: t("library.bulkSaveContextPackDesc", { count: docIds.length }),
        rules: {
          pinnedDocIds: [...docIds],
          excludeSystem: true,
        },
      }),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.contextPacks() });
      inkadeNotifier.success(t("library.bulkSavedContextPackToast", { slug: created.slug }));
      onAfterSave?.();
    },
    onError: (err) => inkadeNotifier.error(t("connect.packSaveFailedToast"), err),
  });
}

export function useUploadLibraryPdfMutation(onOpened: (docId: DocumentId) => void) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      file,
      spaceId,
    }: {
      readonly file: File;
      readonly spaceId?: SpaceId | undefined;
    }) =>
      client.pdf.upload({
        file,
        filename: file.name,
        ...(spaceId ? { spaceId } : {}),
      }),
    onSuccess: async (res) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] }),
        queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "view-query"] }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() }),
      ]);
      inkadeNotifier.success(t("pdfStudy.uploadPdfSuccessToast", { pages: res.asset.pageCount }));
      onOpened(res.document.id);
    },
    onError: (err) => inkadeNotifier.error(t("pdfStudy.uploadPdfFailedToast"), err),
  });
}

export function useQuoteHighlightToDailyMutation() {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  return useMutation<
    { readonly today: string; readonly highlightId: HighlightId },
    unknown,
    WorkspaceHighlightItem
  >({
    mutationFn: async (item) => {
      const today = todayLocalDateString();
      const daily = await client.documents.getDaily(today);
      const note = item.noteMarkdown.trim();
      const markdown = `> ${item.quote.trim()}\n— [[${item.documentTitle}]]${note ? `\n\n${note}` : ""}`;
      await client.outlineNodes.create({
        documentId: daily.document.id,
        parentNodeId: null,
        contentMarkdown: markdown,
      });
      return { today, highlightId: item.id };
    },
    onSuccess: ({ today }) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(today) });
      inkadeNotifier.success(t("document.excerptedToDaily"), today);
    },
    onError: (err) => inkadeNotifier.error(t("document.excerptFailed"), err),
  });
}

export function useSaveBoardViewMutation() {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      groupLabel,
      groupByField,
      filter,
    }: {
      readonly groupLabel: string;
      readonly groupByField: string;
      readonly filter: SavedViewFilter;
    }) =>
      client.savedViews.create({
        name: t("board.saveAsViewName", { field: groupLabel }),
        icon: "KanbanSquare",
        displayMode: "board",
        groupByField,
        filter,
      }),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.savedViews() });
      inkadeNotifier.success(t("nav.savedViewCreated"), created.name);
    },
    onError: (err) => inkadeNotifier.error(t("nav.savedViewCreateFailed"), err),
  });
}
