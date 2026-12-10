import { asSpaceId, type DocumentId, type SpaceId, type TaskPriority, type TaskScheduleSlot } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeMutation } from "@inkade/sdk/react";
import { useCallback } from "react";
import { inferCaptureTitle } from "../../features/capture/quick-capture-core.ts";
import { clearQuickCaptureDraft } from "../../features/capture/quick-capture-storage.ts";
import type { useAppNavigation } from "../../features/shell/navigation.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import type { QuickCaptureCreateIntent } from "./quick-capture-types.ts";
import type { useQuickCaptureFormState } from "./use-quick-capture-form-state.ts";

type FormApi = Pick<ReturnType<typeof useQuickCaptureFormState>, "getValues">;

interface TaskCreateInput {
  readonly title: string;
  readonly noteMarkdown: string;
  readonly spaceId: SpaceId;
  readonly priority: TaskPriority;
  readonly scheduledDate: string;
  readonly scheduledSlot: TaskScheduleSlot | "";
}

export interface UseQuickCaptureTaskCreateParams {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly getValues: FormApi["getValues"];
  readonly readLiveMarkdown: () => string;
  readonly defaultWritableSpaceId: SpaceId;
  readonly flagEmptyDraft: () => void;
  readonly navigation: ReturnType<typeof useAppNavigation>;
  readonly onClose: () => void;
  readonly openDispatchAdeDialog: (target: {
    readonly documentId: DocumentId;
    readonly documentTitle: string;
    readonly excerpt: string;
  }) => void;
}

/** Task-mode commit path: creates a real task (not a document) and honors create/open/dispatch. */
export function useQuickCaptureTaskCreate({
  t,
  getValues,
  readLiveMarkdown,
  defaultWritableSpaceId,
  flagEmptyDraft,
  navigation,
  onClose,
  openDispatchAdeDialog,
}: UseQuickCaptureTaskCreateParams) {
  const createTaskMutation = useInkadeMutation(
    {
      mutationFn: (client, input: TaskCreateInput) =>
        client.tasks.create({
          title: input.title,
          ...(input.noteMarkdown.trim() ? { noteMarkdown: input.noteMarkdown.trim().slice(0, 20000) } : {}),
          spaceId: input.spaceId,
          priority: input.priority === "none" ? null : input.priority,
          scheduledDate: input.scheduledDate ? input.scheduledDate : null,
          scheduledSlot: input.scheduledSlot ? input.scheduledSlot : null,
          parseQuickSyntax: false,
          ...(input.scheduledDate ? { referenceDate: input.scheduledDate } : {}),
        }),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.taskChanged(queryClient),
    },
    { onError: (err) => inkadeNotifier.error(t("composer.taskCreateFailed"), err) },
  );

  const runTaskCreate = useCallback(async (intent: QuickCaptureCreateIntent): Promise<void> => {
    const values = getValues();
    const liveMarkdown = readLiveMarkdown();
    const rawTitle = values.title.trim() || inferCaptureTitle(liveMarkdown, undefined, t("dialogs.defaultCaptureTitle"), 120);
    if (!rawTitle.trim() && !liveMarkdown.trim()) {
      flagEmptyDraft();
      return;
    }
    try {
      const res = await createTaskMutation.mutateAsync({
        title: rawTitle.trim() || t("dialogs.defaultCaptureTitle"),
        noteMarkdown: liveMarkdown,
        spaceId: values.spaceId.trim() ? asSpaceId(values.spaceId.trim()) : defaultWritableSpaceId,
        priority: values.priority,
        scheduledDate: values.scheduledDate,
        scheduledSlot: values.scheduledSlot,
      });
      clearQuickCaptureDraft();
      inkadeNotifier.success(t("composer.taskCreated"), rawTitle.trim() || t("dialogs.defaultCaptureTitle"));
      if (intent === "open" || intent === "dispatch") {
        onClose();
        if (res.document?.id) {
          navigation.openDocument(res.document.id);
          if (intent === "dispatch") {
            openDispatchAdeDialog({
              documentId: res.document.id,
              documentTitle: rawTitle.trim() || t("dialogs.defaultCaptureTitle"),
              excerpt: liveMarkdown.slice(0, 240),
            });
          }
        }
        return;
      }
      onClose();
    } catch {
      // `createTaskMutation` already surfaces the error toast.
    }
  }, [createTaskMutation, defaultWritableSpaceId, flagEmptyDraft, getValues, navigation, onClose, openDispatchAdeDialog, readLiveMarkdown, t]);

  return { createTaskMutation, runTaskCreate };
}
