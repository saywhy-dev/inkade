import { zodResolver } from "@hookform/resolvers/zod";
import {
  extractInlineTags,
  formatDocumentWikilinkTarget,
  parseIsoToLocalCalendarDate,
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type OutlineNode,
  type OutlineNodeId,
  parseQuickTaskSyntax,
  slotForScheduledStartMin,
  type Space,
  type SpaceId,
  type BatchUpdateTasksInput,
  type TaskPriority,
  type ThreadBindingId,
  type UpdateTaskInput,
  type WorkspaceTaskItem,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { toastManager } from "@inkade/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { stripTrailingHashTags } from "./TaskItemCard.tsx";
import type { TaskSchedulePatch } from "./TaskSchedulePopover.tsx";
import type { AppNavigationAdapter } from "../shell/navigation.ts";
import { resolveDefaultWritableSpaceId } from "../shell/new-doc-draft.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import type { QuickAddPreset } from "./types.ts";

export interface UseTasksMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly isReadOnly: boolean;
  readonly todayStr: string;
  readonly tomorrowStr: string;
  readonly quickAddPreset: QuickAddPreset;
  readonly spaceFilter: SpaceId | "__all__";
  readonly spaces: readonly Space[];
  readonly navigation: AppNavigationAdapter;
  readonly onCreatedNode: (node: OutlineNode) => void;
  readonly onClearBatchSelection: () => void;
}

export function useTasksMutations({
  t,
  isReadOnly,
  todayStr,
  tomorrowStr,
  quickAddPreset,
  spaceFilter,
  spaces,
  navigation,
  onCreatedNode,
  onClearBatchSelection,
}: UseTasksMutationsOptions) {
  const client = useInkadeClient();
  const notifier = inkadeNotifier;
  const queryClient = useQueryClient();

  const quickAddSchema = useMemo(
    () =>
      z.object({
        text: z.string().trim().min(1, t("validation.required")),
      }),
    [t],
  );
  const quickAddForm = useForm<{ text: string }>({
    resolver: zodResolver(quickAddSchema),
    defaultValues: { text: "" },
  });
  const watchedQuickAddText = useWatch({ control: quickAddForm.control, name: "text" });
  const [quickAddNote, setQuickAddNote] = useState("");
  const [quickAddNoteExpanded, setQuickAddNoteExpanded] = useState(false);
  const [quickAddLinkDoc, setQuickAddLinkDoc] = useState<DocumentSummary | null>(null);
  const [whenOpenNodeId, setWhenOpenNodeId] = useState<OutlineNodeId | null>(null);
  const [recentlyCompletedIds, setRecentlyCompletedIds] = useState<ReadonlySet<OutlineNodeId>>(
    () => new Set(),
  );
  const completionTimersRef = useRef<Map<OutlineNodeId, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const timers = completionTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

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

  const invalidateTasksQueries = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "tasks"] });
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
    void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "daily"] });
    void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
  }, [queryClient]);

  const toggleTodoMutation = useMutation({
    mutationFn: (vars: {
      readonly node: OutlineNode;
      readonly nextChecked: boolean;
      readonly skipUndo?: boolean;
    }) => client.tasks.update(vars.node.id, { checked: vars.nextChecked }),
    onSuccess: (res, vars) => {
      const nodeId = vars.node.id;
      const prevTimer = completionTimersRef.current.get(nodeId);
      if (prevTimer) {
        clearTimeout(prevTimer);
        completionTimersRef.current.delete(nodeId);
      }

      if (vars.nextChecked) {
        setRecentlyCompletedIds((prev) => new Set(prev).add(nodeId));
        const timer = setTimeout(() => {
          setRecentlyCompletedIds((prev) => {
            if (!prev.has(nodeId)) return prev;
            const next = new Set(prev);
            next.delete(nodeId);
            return next;
          });
          completionTimersRef.current.delete(nodeId);
        }, 1200);
        completionTimersRef.current.set(nodeId, timer);

        if (!vars.skipUndo) {
          const rawTitle =
            vars.node.contentText || vars.node.contentMarkdown || t("common.untitled");
          const cleanToastTitle = stripTrailingHashTags(
            rawTitle,
            extractInlineTags(vars.node.contentMarkdown),
          );
          const toastTitle = res.spawnedNextNode
            ? t("tasks.recurringSpawnedToast", {
                title: cleanToastTitle,
                date: res.spawnedNextNode.scheduledDate ?? todayStr,
              })
            : t("tasks.completedUndoToast", { title: cleanToastTitle });
          if (notifier.withUndo) {
            notifier.withUndo({
              title: toastTitle,
              onUndo: () =>
                toggleTodoMutation.mutate({
                  node: vars.node,
                  nextChecked: false,
                  skipUndo: true,
                }),
            });
          } else {
            notifier.success(toastTitle);
          }
        }
      } else {
        setRecentlyCompletedIds((prev) => {
          if (!prev.has(nodeId)) return prev;
          const next = new Set(prev);
          next.delete(nodeId);
          return next;
        });
      }

      invalidateTasksQueries();
    },
    onError: (err) => notifier.error(t("tasks.toggleFailed"), err),
  });

  const toggleSubtaskMutation = useMutation({
    mutationFn: (vars: { readonly subtaskId: OutlineNodeId; readonly nextChecked: boolean }) =>
      client.tasks.update(vars.subtaskId, { checked: vars.nextChecked }),
    onSuccess: () => {
      invalidateTasksQueries();
    },
    onError: (err) => notifier.error(t("tasks.toggleFailed"), err),
  });

  const quickAddMutation = useMutation({
    mutationFn: async (vars: {
      readonly rawText: string;
      readonly noteMarkdown?: string | undefined;
      readonly documentId?: DocumentId | undefined;
      readonly scheduledDate?: string | null | undefined;
      readonly scheduledSlot?: "today" | "morning" | "afternoon" | "evening" | null | undefined;
      readonly priority?: TaskPriority | undefined;
    }) => {
      if (isReadOnly) throw new Error("Read-only mode");
      const refDate = parseIsoToLocalCalendarDate(todayStr);
      const parsed = parseQuickTaskSyntax(vars.rawText, refDate);
      const effectiveScheduledDate =
        vars.scheduledDate !== undefined
          ? vars.scheduledDate
          : parsed.scheduledDate !== undefined
            ? parsed.scheduledDate
            : quickAddPreset === "tomorrow"
              ? tomorrowStr
              : quickAddPreset === "anytime"
                ? null
                : todayStr;
      const effectiveSlot =
        parsed.scheduledSlot !== undefined
          ? parsed.scheduledSlot
          : vars.scheduledSlot !== undefined
            ? vars.scheduledSlot
            : quickAddPreset === "tonight" && effectiveScheduledDate === todayStr
              ? "evening"
              : undefined;

      return client.tasks.create({
        title: vars.rawText,
        parseQuickSyntax: true,
        referenceDate: todayStr,
        ...(vars.noteMarkdown?.trim() ? { noteMarkdown: vars.noteMarkdown.trim() } : {}),
        ...(vars.documentId ? { documentId: vars.documentId } : {}),
        ...(spaceFilter !== "__all__" && !vars.documentId ? { spaceId: spaceFilter } : {}),
        ...(vars.scheduledDate !== undefined
          ? { scheduledDate: vars.scheduledDate }
          : parsed.scheduledDate === undefined
            ? { scheduledDate: effectiveScheduledDate }
            : {}),
        ...(vars.scheduledSlot !== undefined
          ? { scheduledSlot: vars.scheduledSlot }
          : parsed.scheduledSlot === undefined && effectiveSlot !== undefined
            ? { scheduledSlot: effectiveSlot }
            : {}),
        ...(parsed.scheduledStartMin !== undefined
          ? { scheduledStartMin: parsed.scheduledStartMin }
          : {}),
        ...(parsed.dueDate !== undefined ? { dueDate: parsed.dueDate } : {}),
        ...(vars.priority !== undefined ? { priority: vars.priority } : {}),
      });
    },
    onSuccess: (created) => {
      quickAddForm.reset({ text: "" });
      setQuickAddNote("");
      setQuickAddNoteExpanded(false);
      setQuickAddLinkDoc(null);
      onCreatedNode(created.node);
      invalidateTasksQueries();
      const scheduledDate = created.node.scheduledDate ?? null;
      if (scheduledDate === null) {
        notifier.success(t("tasks.quickAddCreatedAnytimeToast"));
      } else if (scheduledDate === todayStr) {
        notifier.success(t("tasks.quickAddCreatedToast"));
      } else {
        notifier.success(t("tasks.quickAddCreatedForDateToast", { date: scheduledDate }));
      }
    },
    onError: (err) => notifier.error(t("tasks.quickAddCreateFailed"), err),
  });

  const updateScheduleMutation = useMutation({
    mutationFn: async (vars: {
      readonly item: WorkspaceTaskItem;
      readonly patch: TaskSchedulePatch;
    }) => {
      if (isReadOnly) throw new Error("Read-only mode");
      const targetId = vars.item.taskId ?? vars.item.node.id;
      const derivedSlot =
        vars.patch.scheduledSlot !== undefined
          ? vars.patch.scheduledSlot
          : vars.patch.scheduledStartMin !== undefined && vars.patch.scheduledStartMin !== null
            ? slotForScheduledStartMin(vars.patch.scheduledStartMin)
            : undefined;
      return client.tasks.update(targetId, {
        ...(vars.patch.scheduledDate !== undefined
          ? { scheduledDate: vars.patch.scheduledDate }
          : {}),
        ...(derivedSlot !== undefined ? { scheduledSlot: derivedSlot } : {}),
        ...(vars.patch.scheduledStartMin !== undefined
          ? { scheduledStartMin: vars.patch.scheduledStartMin }
          : {}),
        ...(vars.patch.durationMin !== undefined
          ? { durationMin: vars.patch.durationMin }
          : {}),
        ...(vars.patch.priority !== undefined ? { priority: vars.patch.priority } : {}),
        ...(vars.patch.recurrenceRule !== undefined
          ? { recurrenceRule: vars.patch.recurrenceRule }
          : {}),
        ...(vars.patch.dueDate !== undefined ? { dueDate: vars.patch.dueDate } : {}),
      });
    },
    onSuccess: (_res, vars) => {
      setWhenOpenNodeId(null);
      invalidateTasksQueries();
      if (vars.patch.scheduledDate === null) {
        notifier.success(t("tasks.whenClearToAnytime"));
      } else if (typeof vars.patch.scheduledDate === "string") {
        notifier.success(
          vars.patch.scheduledDate === todayStr
            ? t("tasks.rescheduledToast")
            : t("tasks.whenRescheduledToast", { date: vars.patch.scheduledDate }),
        );
      } else if (vars.patch.priority !== undefined) {
        notifier.success(t("tasks.boardPriorityUpdatedToast"));
      } else {
        notifier.success(t("tasks.boardRescheduledToast"));
      }
    },
    onError: (err) => notifier.error(t("tasks.rescheduleFailed"), err),
  });

  const updateDetailMutation = useMutation({
    mutationFn: async (vars: {
      readonly item: WorkspaceTaskItem;
      readonly patch: UpdateTaskInput;
    }) => {
      if (isReadOnly) throw new Error("Read-only mode");
      const targetId = vars.item.taskId ?? vars.item.node.id;
      return client.tasks.update(targetId, vars.patch);
    },
    onSuccess: () => {
      invalidateTasksQueries();
    },
    onError: (err, vars) => {
      const isScheduleOnly =
        vars.patch.scheduledDate !== undefined ||
        vars.patch.scheduledStartMin !== undefined ||
        vars.patch.scheduledSlot !== undefined ||
        vars.patch.durationMin !== undefined;
      notifier.error(
        isScheduleOnly ? t("tasks.rescheduleFailed") : t("tasks.detailSaveFailed"),
        err,
      );
    },
  });

  const batchUpdateMutation = useMutation({
    mutationFn: (input: BatchUpdateTasksInput) => {
      if (isReadOnly) throw new Error("Read-only mode");
      return client.tasks.batchUpdate(input);
    },
    onSuccess: (res) => {
      onClearBatchSelection();
      invalidateTasksQueries();
      notifier.success(t("tasks.batchUpdatedToast", { count: res.updated.length }));
    },
    onError: (err) => notifier.error(t("tasks.batchUpdateFailed"), err),
  });

  const markBindingReadMutation = useMutation({
    mutationFn: (bindingId: ThreadBindingId) =>
      client.threadBindings.update(bindingId, { unreadResult: false }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "tasks"] });
      void queryClient.invalidateQueries({
        queryKey: [...inkadeQueryKeys.all, "thread-bindings"],
      });
    },
    onError: (err) => notifier.error(t("daily.markReadFailed"), err),
  });

  const deleteTaskMutation = useMutation({
    mutationFn: async (item: WorkspaceTaskItem) => {
      if (isReadOnly) throw new Error("Read-only mode");
      const isMarkdownEngine =
        item.sourceEngine === "markdown" ||
        item.document.kind === "article" ||
        item.document.kind === "clip";
      if (isMarkdownEngine) {
        throw new Error("Markdown tasks cannot be deleted from drawer");
      }
      return client.outlineNodes.delete(item.node.id);
    },
    onSuccess: (_deleted, item) => {
      invalidateTasksQueries();
      void queryClient.invalidateQueries({
        queryKey: inkadeQueryKeys.outlineNodes(item.document.id),
      });
      notifier.success(t("tasks.deleteSuccessToast"));
    },
    onError: (err) => notifier.error(t("tasks.deleteFailedToast"), err),
  });

  const convertNoteToDocMutation = useMutation({
    mutationFn: async (vars: {
      readonly item: WorkspaceTaskItem;
      readonly noteMarkdown: string;
    }): Promise<{
      readonly article: DocumentRecord;
      readonly nextNote: string;
      readonly beforeNote: string;
      readonly wikilinkSnippet: string;
      readonly item: WorkspaceTaskItem;
    }> => {
      if (isReadOnly) throw new Error("Read-only mode");
      const trimmedNote = vars.noteMarkdown.trim();
      if (!trimmedNote) throw new Error(t("validation.required"));
      const targetSpaceId = resolveDefaultWritableSpaceId(
        spaces,
        undefined,
        vars.item.document.dailyDate ? undefined : vars.item.document.spaceId,
      );
      const rawTitle = (
        vars.item.node.contentText ||
        vars.item.node.contentMarkdown ||
        trimmedNote.split("\n")[0]?.replace(/^#+\s*/, "") ||
        ""
      )
        .trim()
        .slice(0, 120);
      const article = await client.documents.create({
        spaceId: targetSpaceId,
        kind: "article",
        title: rawTitle || t("common.untitled"),
        contentMarkdown: trimmedNote,
      });
      const wikilinkSnippet = formatDocumentWikilinkTarget(article, t("common.untitled"));
      const nextNote = wikilinkSnippet;
      await client.tasks.update(vars.item.taskId ?? vars.item.node.id, {
        noteMarkdown: nextNote,
      });
      return {
        article,
        nextNote,
        beforeNote: vars.noteMarkdown,
        wikilinkSnippet,
        item: vars.item,
      };
    },
    onSuccess: ({ article, nextNote, beforeNote, wikilinkSnippet, item }) => {
      invalidateTasksQueries();
      const articleTitle = resolveDocumentDisplayTitle(article, t("common.untitled"));
      let toastId = "";
      toastId = toastManager.add({
        title: t("tasks.convertNoteSuccessTitle", { title: articleTitle }),
        description: React.createElement(
          "button",
          {
            className: "mt-0.5 cursor-pointer text-xs font-medium text-primary underline-offset-2 hover:underline",
            onClick: () => {
              if (toastId) toastManager.close(toastId);
              navigation.openDocument(article.id);
            },
            type: "button",
          },
          t("tasks.convertNoteOpenDoc"),
        ),
        type: "info",
        timeout: 6500,
        actionProps: {
          children: t("tasks.convertNoteUndo"),
          onClick: () => {
            if (toastId) toastManager.close(toastId);
            void (async () => {
              try {
                const targetId = item.taskId ?? item.node.id;
                const liveNodes = await client.outlineNodes.list(item.document.id);
                const liveNode = liveNodes.find((n) => n.id === item.node.id);
                const currentNote = liveNode?.noteMarkdown ?? nextNote;
                const revertedNote =
                  currentNote === nextNote
                    ? beforeNote
                    : currentNote.replace(wikilinkSnippet, beforeNote).trim();
                await client.tasks.update(targetId, { noteMarkdown: revertedNote });
                await client.documents.trash(article.id);
                invalidateTasksQueries();
              } catch (err) {
                notifier.error(t("tasks.convertNoteFailed"), err);
              }
            })();
          },
        },
      });
    },
    onError: (err) => notifier.error(t("tasks.convertNoteFailed"), err),
  });

  const handleQuickAddSubmit = quickAddForm.handleSubmit((values) => {
    const trimmed = values.text.trim();
    if (!trimmed || quickAddMutation.isPending) return;
    quickAddMutation.mutate({
      rawText: trimmed,
      noteMarkdown: quickAddNote,
      documentId: quickAddLinkDoc?.id,
    });
  });

  return {
    quickAddForm,
    watchedQuickAddText,
    quickAddNote,
    setQuickAddNote,
    quickAddNoteExpanded,
    setQuickAddNoteExpanded,
    quickAddLinkDoc,
    setQuickAddLinkDoc,
    parsedQuickSyntax,
    hasQuickTokens,
    whenOpenNodeId,
    setWhenOpenNodeId,
    recentlyCompletedIds,
    toggleTodoMutation,
    toggleSubtaskMutation,
    quickAddMutation,
    updateScheduleMutation,
    updateDetailMutation,
    batchUpdateMutation,
    markBindingReadMutation,
    deleteTaskMutation,
    convertNoteToDocMutation,
    handleQuickAddSubmit,
  };
}
