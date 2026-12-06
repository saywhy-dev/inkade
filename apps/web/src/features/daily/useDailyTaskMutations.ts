import type { OutlineNode, OutlineNodeId, UpdateOutlineNodeInput } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { type DailyOutlineResponse, type InkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useBoundMutation } from "../shell/useBoundMutation.ts";
import type { TaskSchedulePatch } from "../tasks/TaskSchedulePopover.tsx";

export type TaskEndpointPatchInput = Readonly<
  Pick<
    UpdateOutlineNodeInput,
    | "contentMarkdown"
    | "noteMarkdown"
    | "checked"
    | "priority"
    | "scheduledDate"
    | "scheduledSlot"
    | "scheduledStartMin"
    | "durationMin"
    | "recurrenceRule"
    | "dueDate"
  >
>;

/**
 * Builds a clean partial payload for `client.tasks.update`, omitting `undefined` keys
 * and filtering `checked` to strict boolean transitions.
 */
export function buildTaskUpdatePayload(
  patch: TaskSchedulePatch | TaskEndpointPatchInput,
): Parameters<InkadeClient["tasks"]["update"]>[1] {
  const inputPatch = patch as TaskEndpointPatchInput;
  return {
    ...(inputPatch.contentMarkdown !== undefined
      ? { contentMarkdown: inputPatch.contentMarkdown }
      : {}),
    ...(inputPatch.noteMarkdown !== undefined ? { noteMarkdown: inputPatch.noteMarkdown } : {}),
    ...(typeof inputPatch.checked === "boolean" ? { checked: inputPatch.checked } : {}),
    ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
    ...(patch.scheduledDate !== undefined ? { scheduledDate: patch.scheduledDate } : {}),
    ...(patch.scheduledSlot !== undefined ? { scheduledSlot: patch.scheduledSlot } : {}),
    ...(patch.scheduledStartMin !== undefined
      ? { scheduledStartMin: patch.scheduledStartMin }
      : {}),
    ...(patch.durationMin !== undefined ? { durationMin: patch.durationMin } : {}),
    ...(patch.recurrenceRule !== undefined ? { recurrenceRule: patch.recurrenceRule } : {}),
    ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
  };
}

export interface UpdateTaskScheduleVars {
  readonly nodeId: OutlineNodeId;
  readonly patch: TaskSchedulePatch;
  readonly date?: string | undefined;
}

/**
 * Task scheduling mutation for Daily focus lists and Kanban cards.
 */
export function useDailyTaskMutations({
  t,
  activeDate,
  setSchedulePopoverTaskId,
}: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly activeDate: string;
  readonly setSchedulePopoverTaskId: React.Dispatch<React.SetStateAction<OutlineNodeId | null>>;
}) {
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const bound = { activeDate, setSchedulePopoverTaskId };

  const updateTaskScheduleMutation = useBoundMutation<
    { readonly node: OutlineNode; readonly spawnedNextNode?: OutlineNode | null | undefined },
    Error,
    UpdateTaskScheduleVars,
    typeof bound
  >({
    bound,
    mutationFn: (vars) =>
      client.tasks.update(vars.nodeId, buildTaskUpdatePayload(vars.patch)),
    successTitle: () => t("daily.scheduleUpdatedToast"),
    errorTitle: () => t("tasks.rescheduleFailed"),
    onSuccess: (res, vars, _ctx, currentBound) => {
      currentBound.setSchedulePopoverTaskId(null);
      const resolvedDate = vars.date ?? currentBound.activeDate;
      const queryKey = inkadeQueryKeys.dailyOutline(resolvedDate);
      queryClient.setQueryData<DailyOutlineResponse>(queryKey, (prev) =>
        prev
          ? { ...prev, nodes: prev.nodes.map((node) => (node.id === res.node.id ? res.node : node)) }
          : prev,
      );
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tasksPrefix() });
    },
  });

  return { updateTaskScheduleMutation };
}
