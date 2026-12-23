import type { TaskRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeMutation } from "@inkade/client-runtime";
import { inkadeNotifier } from "../../shell/notifier.ts";

/**
 * Duplicates a task with its full schedule/project metadata (not just the title), so
 * "copy this timeblock" from the Agenda popover produces another block on the same slot.
 */
export function useAgendaTaskDuplicate(): {
  readonly isPending: boolean;
  readonly duplicateTask: (task: TaskRecord) => void;
} {
  const { t } = useInkadeTranslation();
  const mutation = useInkadeMutation<TaskRecord, TaskRecord>(
    {
      mutationFn: (client, task) =>
        client.tasks.create({
          spaceId: task.spaceId,
          projectId: task.projectId,
          title: t("tasks.agendaDuplicateTitle", { title: task.title }),
          descriptionMarkdown: task.descriptionMarkdown,
          priority: task.priority,
          scheduledDate: task.scheduledDate,
          scheduledEndDate: task.scheduledEndDate ?? null,
          scheduledSlot: task.scheduledSlot,
          scheduledStartMin: task.scheduledStartMin,
          durationMin: task.durationMin,
          dueDate: task.dueDate,
          dueTimeMin: task.dueTimeMin,
          timezone: task.timezone,
          recurrenceRule: task.recurrenceRule,
          recurrenceMode: task.recurrenceMode,
          tags: [...task.tags],
          parseQuickSyntax: false,
        }),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.taskChanged(queryClient),
    },
    {
      onSuccess: () => inkadeNotifier.success(t("tasks.agendaDuplicateToast")),
      onError: (error) => inkadeNotifier.error(t("tasks.agendaDuplicateFailed"), error),
    },
  );

  return {
    isPending: mutation.isPending,
    duplicateTask: (task) => mutation.mutate(task),
  };
}
