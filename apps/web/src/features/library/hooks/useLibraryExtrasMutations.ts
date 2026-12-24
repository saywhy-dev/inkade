import {
  CORE_ENTITY_TYPES,
  todayLocalDateString,
  type ContextPack,
  type DocumentId,
  type EntityCommentId,
  type EntityCommentListItem,
  type SpaceId,
  type UploadPdfWorkspaceResult,
  TASK_SOURCE_KINDS,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { resolveUserTimeZone } from "../../tasks/agenda/agenda-timezone.ts";
import { useState } from "react";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeMutation,
  useLocalFirstDailyAppend,
  useLocalFirstTaskMutations,
} from "@inkade/client-runtime";
import { createSubmissionDedupe } from "../../../lib/submission-dedupe.ts";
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
        if (res.asset.pageCount === 0) {
          inkadeNotifier.success(t("pdfStudy.uploadPdfProcessingToast"));
        } else {
          inkadeNotifier.success(t("pdfStudy.uploadPdfSuccessToast", { pages: res.asset.pageCount }));
        }
        onOpened(res.document.id);
      },
      onError: (err) => inkadeNotifier.error(t("pdfStudy.uploadPdfFailedToast"), err),
    },
  );
}

const highlightDailyExcerptDedupe = createSubmissionDedupe({ cooldownMs: 3_000 });

export function useQuoteCommentToDailyMutation() {
  const { t } = useInkadeTranslation();
  const dailyAppend = useLocalFirstDailyAppend();

  return useInkadeMutation<
    { readonly today: string; readonly commentId: EntityCommentId } | null,
    EntityCommentListItem
  >(
    {
      mutationFn: async (_client, item) => {
        const today = todayLocalDateString();
        const dedupeKey = `highlight-daily:${today}:${item.id}`;
        const result = await highlightDailyExcerptDedupe.run(dedupeKey, async () => {
          const quote = item.anchor?.quote?.trim() ?? "";
          const note = item.bodyMarkdown.trim();
          const targetLabel = item.targetTitle?.trim() || item.targetId;
          const refLabel = item.targetType === CORE_ENTITY_TYPES.byKey.Document ? `[[${targetLabel}]]` : targetLabel;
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
        });
        return result.status === "ran" ? result.value : null;
      },
    },
    {
      networkMode: "always",
      onSuccess: (result) => {
        if (!result) return;
        inkadeNotifier.success(t("document.excerptedToDaily"), result.today);
      },
      onError: (err) => inkadeNotifier.error(t("document.excerptFailed"), err),
    },
  );
}

const HIGHLIGHT_TASK_TITLE_MAX = 120;

function buildHighlightTaskTitle(item: EntityCommentListItem): string {
  const quote = item.anchor?.quote?.trim() ?? "";
  const fallback = item.bodyMarkdown.replace(/[#*>`_~\[\]]/g, " ").replace(/\s+/g, " ").trim();
  const candidate = (quote || fallback).split("\n")[0]?.trim() ?? "";
  if (!candidate) return "";
  return candidate.length > HIGHLIGHT_TASK_TITLE_MAX
    ? `${candidate.slice(0, HIGHLIGHT_TASK_TITLE_MAX)}…`
    : candidate;
}

function buildHighlightTaskDescription(item: EntityCommentListItem): string {
  const quote = item.anchor?.quote?.trim() ?? "";
  const note = item.bodyMarkdown.trim();
  const targetLabel = item.targetTitle?.trim() || item.targetId;
  const reference = item.targetType === CORE_ENTITY_TYPES.byKey.Document ? `[[${targetLabel}]]` : targetLabel;
  const parts = [quote ? `> ${quote}` : "", note, `— 来自高亮：${reference}`].filter(Boolean);
  return parts.join("\n\n");
}

/**
 * Turns one highlight into a real first-class task that still carries its source quote and a
 * reference back to the document it was taken from — a highlight is only useful if it can become
 * work. The toast keeps a one-click jump to the task list, never a silent success.
 */
export function useHighlightToTaskMutation(onOpenTasks: () => void) {
  const { t } = useInkadeTranslation();
  const taskMutations = useLocalFirstTaskMutations();
  const [pendingId, setPendingId] = useState<EntityCommentId | null>(null);

  const convert = async (item: EntityCommentListItem): Promise<void> => {
    const title = buildHighlightTaskTitle(item);
    if (!title) {
      inkadeNotifier.warning(t("tasks.quickAddCreateFailed"));
      return;
    }
    setPendingId(item.id);
    try {
      await taskMutations.create.mutateAsync({
        input: {
          title,
          spaceId: item.spaceId,
          descriptionMarkdown: buildHighlightTaskDescription(item),
          sourceKind: TASK_SOURCE_KINDS.byKey.Native,
          timezone: resolveUserTimeZone(),
        },
      });
      inkadeNotifier.withAction({
        title: t("library.highlightToTaskToast"),
        description: t("library.highlightToTaskToastDesc", { title }),
        actionLabel: t("library.highlightToTaskOpenAction"),
        onAction: onOpenTasks,
      });
    } catch (error) {
      inkadeNotifier.error(t("library.highlightToTaskFailed"), error);
    } finally {
      setPendingId(null);
    }
  };

  return { isPending: pendingId !== null, pendingId, convert };
}
