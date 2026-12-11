import { zodResolver } from "@hookform/resolvers/zod";
import {
  parseIsoToLocalCalendarDate,
  parseQuickTaskSyntax,
  type ProjectId,
  type SpaceId,
  type WorkflowStateId,
} from "@inkade/core";
import { useCallback, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import type { SharedI18nTranslateFn } from "../../shared/formatters.ts";

export function useTasksQuickAddState({
  t,
  todayStr,
}: {
  readonly t: SharedI18nTranslateFn;
  readonly todayStr: string;
}) {
  const quickAddSchema = useMemo(
    () => z.object({ text: z.string().trim().min(1, t("validation.required")) }),
    [t],
  );
  const quickAddForm = useForm<{ text: string }>({
    resolver: zodResolver(quickAddSchema),
    defaultValues: { text: "" },
  });
  const watchedQuickAddText = useWatch({ control: quickAddForm.control, name: "text" });
  const [quickAddNote, setQuickAddNote] = useState("");
  const [quickAddNoteExpanded, setQuickAddNoteExpanded] = useState(false);
  const [quickAddSpaceId, setQuickAddSpaceId] = useState<SpaceId | null>(null);
  const [quickAddProjectId, setQuickAddProjectId] = useState<ProjectId | null>(null);
  const [quickAddStatusId, setQuickAddStatusId] = useState<WorkflowStateId | null>(null);

  const parsedQuickSyntax = useMemo(
    () => parseQuickTaskSyntax(watchedQuickAddText, parseIsoToLocalCalendarDate(todayStr)),
    [todayStr, watchedQuickAddText],
  );

  const hasQuickTokens = Boolean(
    watchedQuickAddText.trim() &&
      (parsedQuickSyntax.priority !== undefined ||
        parsedQuickSyntax.scheduledDate !== undefined ||
        parsedQuickSyntax.scheduledStartMin !== undefined ||
        parsedQuickSyntax.scheduledSlot !== undefined ||
        parsedQuickSyntax.durationMin !== undefined ||
        parsedQuickSyntax.dueDate !== undefined ||
        parsedQuickSyntax.recurrenceRule !== undefined),
  );

  const resetQuickAdd = useCallback(() => {
    quickAddForm.reset({ text: "" });
    setQuickAddNote("");
    setQuickAddNoteExpanded(false);
  }, [quickAddForm]);

  return {
    quickAddForm,
    watchedQuickAddText,
    quickAddNote,
    setQuickAddNote,
    quickAddNoteExpanded,
    setQuickAddNoteExpanded,
    quickAddSpaceId,
    setQuickAddSpaceId,
    quickAddProjectId,
    setQuickAddProjectId,
    quickAddStatusId,
    setQuickAddStatusId,
    parsedQuickSyntax,
    hasQuickTokens,
    resetQuickAdd,
  };
}
