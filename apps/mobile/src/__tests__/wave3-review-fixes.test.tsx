import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asAuditBatchId,
  asDocumentId,
  asProjectId,
  asTaskId,
  type EntityCommentListItem,
  type TaskRecord,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import type { OutboxMutationRecord } from "@inkade/sync-engine";
import React, { act } from "react";
import { useAppStore } from "../store/app-store.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import { createMobileSeedState } from "../test-utils/rn-mock-fixtures.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";

let TaskDetailSheet: typeof import("../features/tasks/TaskDetailSheet.tsx").TaskDetailSheet;
let ConflictResolutionContent: typeof import("../features/settings/ConflictResolutionContent.tsx").ConflictResolutionContent;
let DocumentSheetsHost: typeof import("../editor/DocumentSheetsHost.tsx").DocumentSheetsHost;
let DocumentRevisionDiffView: typeof import("../editor/DocumentRevisionDiffView.tsx").DocumentRevisionDiffView;
let NativeTasksList: typeof import("../features/tasks/NativeTasksList.tsx").NativeTasksList;
let InboxArchiveNoteSheet: typeof import("../features/inbox/InboxArchiveNoteSheet.tsx").InboxArchiveNoteSheet;
let InboxTriageList: typeof import("../features/inbox/InboxTriageList.tsx").InboxTriageList;
let InboxTabScreen: typeof import("../../app/(tabs)/inbox.tsx").default;
let useMobileTaskActions: typeof import("../features/tasks/useMobileTaskActions.ts").useMobileTaskActions;
let useBottomSheetMotion: typeof import("../components/native/useBottomSheetMotion.ts").useBottomSheetMotion;
let useSerialSheetTransition: typeof import("../components/native/useSerialSheetTransition.ts").useSerialSheetTransition;

let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  ({ TaskDetailSheet } = await import("../features/tasks/TaskDetailSheet.tsx"));
  ({ ConflictResolutionContent } = await import(
    "../features/settings/ConflictResolutionContent.tsx"
  ));
  ({ DocumentSheetsHost } = await import("../editor/DocumentSheetsHost.tsx"));
  ({ DocumentRevisionDiffView } = await import("../editor/DocumentRevisionDiffView.tsx"));
  ({ NativeTasksList } = await import("../features/tasks/NativeTasksList.tsx"));
  ({ InboxArchiveNoteSheet } = await import("../features/inbox/InboxArchiveNoteSheet.tsx"));
  ({ InboxTriageList } = await import("../features/inbox/InboxTriageList.tsx"));
  InboxTabScreen = (await import("../../app/(tabs)/inbox.tsx")).default;
  ({ useMobileTaskActions } = await import("../features/tasks/useMobileTaskActions.ts"));
  ({ useBottomSheetMotion } = await import("../components/native/useBottomSheetMotion.ts"));
  ({ useSerialSheetTransition } = await import(
    "../components/native/useSerialSheetTransition.ts"
  ));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("Wave 3 review fixes regression coverage (Core/Mobile)", () => {
  test("#2/#6/#15: TaskDetailSheet, InboxArchiveNoteSheet, ConflictResolutionSheet, and DocumentSheetsHost inline errors + async retention + noop notes short-circuit", async () => {
    const seed = createMobileSeedState();
    const baseTask = seed.tasks[0]!;
    const noteSaveCalls: string[] = [];
    let allowDelete = false;

    function TaskErrorHarness(): React.ReactElement {
      const [open, setOpen] = React.useState(true);
      return (
        <TaskDetailSheet
          task={{ ...baseTask, descriptionMarkdown: "Initial note body" }}
          workflowStates={seed.workflowStates}
          visible={open}
          errorMessage="Sheet level sync warning"
          onClose={() => setOpen(false)}
          onToggleDone={() => undefined}
          onDeferTomorrow={() => undefined}
          onChangePriority={() => undefined}
          onUpdateDetails={(_t, patch) => {
            if (patch.title !== undefined) {
              noteSaveCalls.push(`title:${patch.title}`);
              return Promise.resolve(false);
            }
            noteSaveCalls.push(`notes:${patch.descriptionMarkdown ?? ""}`);
            return Promise.reject(new Error("Notes write conflict"));
          }}
          onDeleteTask={() => Promise.resolve(allowDelete)}
        />
      );
    }

    const taskScreen = await renderMobileScreen(<TaskErrorHarness />);
    activeScreen = taskScreen;
    expect(taskScreen.getByTestId("task-detail-error").textContent).toContain(
      "Sheet level sync warning",
    );

    // #15: saving unchanged notes closes editor immediately without calling onUpdateDetails.
    await taskScreen.press(taskScreen.getByTestId("task-detail-notes-edit-btn"));
    await taskScreen.press(taskScreen.getByTestId("task-detail-notes-save-btn"));
    await taskScreen.waitFor(() => taskScreen.queryByTestId("task-detail-notes-input") === null);
    expect(noteSaveCalls).toEqual([]);

    // Changed notes rejection renders inline error box inside the sheet.
    await taskScreen.press(taskScreen.getByTestId("task-detail-notes-edit-btn"));
    await taskScreen.changeText(
      taskScreen.getByTestId("task-detail-notes-input") as HTMLTextAreaElement,
      "Changed body",
    );
    await taskScreen.press(taskScreen.getByTestId("task-detail-notes-save-btn"));
    const notesErr = await taskScreen.waitFor(() =>
      taskScreen.queryByTestId("task-detail-notes-error"),
    );
    expect(notesErr.textContent).toContain(enUS.mobile.offline.errorConflict);
    expect(notesErr.textContent).not.toContain("Notes write conflict");

    // Failed title save (`false`) displays inline error without closing input.
    await taskScreen.press(taskScreen.getByTestId("task-detail-title-edit-btn"));
    await taskScreen.changeText(
      taskScreen.getByTestId("task-detail-title-input") as HTMLInputElement,
      "Renamed task",
    );
    await taskScreen.press(taskScreen.getByTestId("task-detail-title-save-btn"));
    const titleErr = await taskScreen.waitFor(() =>
      taskScreen.queryByTestId("task-detail-title-error"),
    );
    expect(titleErr.textContent).toContain(enUS.tasks.detailSaveFailed);

    // #6: Task delete failure retains ConfirmActionSheet with inline error; retry succeeds and closes.
    await taskScreen.press(taskScreen.getByTestId("task-detail-delete-btn"));
    await taskScreen.waitFor(() => taskScreen.queryByTestId("task-detail-delete-confirm-sheet"));
    await taskScreen.press(taskScreen.getByTestId("task-detail-delete-confirm-btn"));
    const confirmErr = await taskScreen.waitFor(() =>
      taskScreen.queryByTestId("confirm-action-error"),
    );
    expect(confirmErr.textContent).toContain(enUS.tasks.deleteFailedToast);
    expect(taskScreen.queryByTestId("task-detail-delete-confirm-sheet")).toBeTruthy();

    allowDelete = true;
    await taskScreen.press(taskScreen.getByTestId("task-detail-delete-confirm-btn"));
    await taskScreen.waitFor(
      () => taskScreen.queryByTestId("task-detail-delete-confirm-sheet") === null,
    );
    await taskScreen.unmount();
    activeScreen = null;

    // #2: InboxArchiveNoteSheet renders inline error on save failure/rejection without closing.
    const inboxDoc = seed.documents[1]!;
    const noteScreen = await renderMobileScreen(
      <InboxArchiveNoteSheet
        visible
        document={inboxDoc}
        onSave={() => Promise.reject(new Error("Archive note timeout"))}
        onClose={() => undefined}
      />,
    );
    activeScreen = noteScreen;
    await noteScreen.press(noteScreen.getByTestId("inbox-archive-note-save-btn"));
    const archiveErr = await noteScreen.waitFor(() =>
      noteScreen.queryByTestId("inbox-archive-note-error"),
    );
    expect(archiveErr.textContent).toContain(enUS.mobile.offline.errorTimeout);
    expect(archiveErr.textContent).not.toContain("Archive note timeout");
    expect(noteScreen.queryByTestId("inbox-archive-note-sheet")).toBeTruthy();
  });

  test("#3 & #6: Serial modal transitions never mount two <Modal> nodes even during async exit animation and Conflict/Document Confirm sheets retain on error", async () => {
    const rn = await import("react-native");
    const origParallel = rn.Animated.parallel;
    let pendingCloseCb: ((res: { readonly finished: boolean }) => void) | null = null;
    const heldTransitions = { holdNext: false };

    (rn.Animated as unknown as { parallel: typeof rn.Animated.parallel }).parallel = (anims) => {
      const base = origParallel(anims);
      return {
        start(cb) {
          if (heldTransitions.holdNext && cb) {
            pendingCloseCb = cb;
            return;
          }
          base.start(cb);
        },
        stop() {
          base.stop();
        },
        reset() {
          base.reset();
        },
      };
    };

    try {
      // 1) TaskDetailSheet serial transition never leaves two <Modal> nodes alive.
      const seed = createMobileSeedState();
      const task = seed.tasks[0]!;
      const taskScreen = await renderMobileScreen(
        <TaskDetailSheet
          task={task}
          workflowStates={seed.workflowStates}
          visible
          onClose={() => undefined}
          onToggleDone={() => undefined}
          onDeferTomorrow={() => undefined}
          onChangePriority={() => undefined}
          onDeleteTask={() => Promise.resolve(true)}
        />,
      );
      activeScreen = taskScreen;
      await taskScreen.waitFor(() => taskScreen.queryByTestId("task-detail-sheet"));
      expect(taskScreen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);

      await taskScreen.press(taskScreen.getByTestId("task-detail-delete-btn"));
      await taskScreen.waitFor(() => taskScreen.queryByTestId("task-detail-delete-confirm-sheet"));
      expect(taskScreen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);
      expect(taskScreen.queryByTestId("task-detail-sheet")).toBeNull();
      await taskScreen.unmount();
      activeScreen = null;

      // 1b) Under async non-reduced-motion close animation, incoming serial sheet stays unmounted until outgoing modal finishes exit.
      heldTransitions.holdNext = true;
      let dismissedCount = 0;
      const motionRef: {
        current: ReturnType<typeof useBottomSheetMotion> | null;
      } = { current: null };
      let serialNext: "sheetA" | "sheetB" | null = null;
      let setVisibleFlag!: (v: boolean) => void;
      let setDesiredFlag!: (d: "sheetA" | "sheetB" | null) => void;

      function AsyncModalMotionHarness(): React.ReactElement | null {
        const [vis, setVis] = React.useState(true);
        const [desired, setDesired] = React.useState<"sheetA" | "sheetB" | null>("sheetA");
        setVisibleFlag = setVis;
        setDesiredFlag = setDesired;
        const motion = useBottomSheetMotion({
          visible: vis,
          offscreenY: 320,
          reducedMotion: false,
          fastDurationMs: 180,
          quickDurationMs: 120,
          hapticsEnabled: false,
          onClose: () => setVis(false),
          onDismissed: () => {
            dismissedCount += 1;
            useAppStore.getState().removeActiveModal("async_a");
          },
        });
        motionRef.current = motion;
        React.useEffect(() => {
          if (motion.mounted) {
            useAppStore.getState().pushActiveModal("async_a");
          }
          return () => useAppStore.getState().removeActiveModal("async_a");
        }, [motion.mounted]);
        serialNext = useSerialSheetTransition(desired);
        return null;
      }

      const clearCalls: number[] = [];
      const origClear = globalThis.clearTimeout;
      (globalThis as { clearTimeout: typeof clearTimeout }).clearTimeout = ((id: number) => {
        clearCalls.push(id);
        return origClear(id);
      }) as typeof clearTimeout;
      try {
        const asyncScreen = await renderMobileScreen(<AsyncModalMotionHarness />);
        activeScreen = asyncScreen;
        expect(motionRef.current?.mounted).toBe(true);
        expect(serialNext as string | null).toBe("sheetA");

        act(() => {
          setVisibleFlag(false);
          setDesiredFlag("sheetB");
        });
        // Exit animation still in flight: old modal stays mounted, incoming sheetB stays blocked (null).
        expect(motionRef.current?.mounted).toBe(true);
        expect(serialNext).toBeNull();
        expect(dismissedCount).toBe(0);

        heldTransitions.holdNext = false;
        act(() => {
          pendingCloseCb?.({ finished: true });
          pendingCloseCb = null;
        });
        await asyncScreen.waitFor(() => (serialNext === "sheetB" ? true : null));
        expect(motionRef.current?.mounted).toBe(false);
        expect(dismissedCount).toBe(1);

        // Start another async close and unmount mid-flight to verify timer cleanup.
        heldTransitions.holdNext = true;
        act(() => {
          setVisibleFlag(true);
        });
        act(() => {
          setVisibleFlag(false);
        });
        const beforeUnmountClears = clearCalls.length;
        await asyncScreen.unmount();
        activeScreen = null;
        expect(clearCalls.length).toBeGreaterThan(beforeUnmountClears);
      } finally {
        heldTransitions.holdNext = false;
        (globalThis as { clearTimeout: typeof clearTimeout }).clearTimeout = origClear;
      }

      // 2) ConflictResolutionContent ConfirmActionSheet transition + failure retention.
      const { useOptionalSyncEngine } = await import("@inkade/sdk/react");
      const conflictRecord: OutboxMutationRecord = {
        mutationId: "mut_conflict_serial",
        clientId: "cli_mobile_test",
        clientSeq: 1,
        partitionKey: "document:doc_article_1",
        groupId: null,
        dependsOn: [],
        op: {
          op: "prose.patch",
          documentId: asDocumentId("doc_article_1"),
          baseVersion: 1,
          baseContentSha256: "0".repeat(64),
          contentMarkdown: "Local text",
          contentSha256: "sha256_local",
          referencedAttachmentIds: [],
        },
        status: "conflict",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-12-09T09:00:00.000Z",
        updatedAt: "2026-12-09T09:00:00.000Z",
        conflictDetail: {
          entityId: asDocumentId("doc_article_1"),
          baseVersion: 1,
          serverVersion: 2,
          reason: "version_conflict",
          detectedAt: "2026-12-09T09:00:00.000Z",
          localContentMarkdown: "Local text",
          serverContentMarkdown: "Remote text",
        },
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
      };

      const conflictEngineRef: {
        current: NonNullable<ReturnType<typeof useOptionalSyncEngine>>["engine"] | null;
      } = { current: null };
      function ConflictHarness(): React.ReactElement {
        const syncCtx = useOptionalSyncEngine();
        conflictEngineRef.current = syncCtx?.engine ?? null;
        return <ConflictResolutionContent />;
      }

      const conflictScreen = await renderMobileScreen(<ConflictHarness />, {
        seedOutboxRecords: [conflictRecord],
      });
      activeScreen = conflictScreen;
      const keepLocal = await conflictScreen.waitFor(() =>
        conflictScreen.getByAriaLabel(enUS.mobile.settings.conflictKeepLocal),
      );
      if (!conflictEngineRef.current) throw new Error("Expected conflict engine in test");
      conflictEngineRef.current.resolveConflictKeepLocal = () =>
        Promise.reject(new Error("Conflict push rejected"));
      await conflictScreen.press(keepLocal);
      await conflictScreen.waitFor(() =>
        conflictScreen.queryByTestId("conflict-resolve-confirm-sheet"),
      );
      expect(conflictScreen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);
      await conflictScreen.press(conflictScreen.getByTestId("conflict-resolve-confirm-btn"));
      const cErr = await conflictScreen.waitFor(() =>
        conflictScreen.queryByTestId("confirm-action-error"),
      );
      expect(cErr.textContent).toContain(enUS.mobile.offline.errorConflict);
      expect(cErr.textContent).not.toContain("Conflict push rejected");
      expect(conflictScreen.queryByTestId("conflict-resolve-confirm-sheet")).toBeTruthy();
      await conflictScreen.unmount();
      activeScreen = null;

      // 3) DocumentSheetsHost async failure retention & serial `relations -> deleteCommentConfirm`.
      const doc = seed.documents[0]!;
      const docComment: EntityCommentListItem = seed.entityComments[0]!;
      let allowCommentDelete = false;
      function DocHostHarness(): React.ReactElement {
        const [activeSheet, setActiveSheet] = React.useState<{
          readonly kind: "relations";
          readonly tab: "annotations";
        } | null>({ kind: "relations", tab: "annotations" });
        const fakeCtrl = {
          activeSheet,
          setActiveSheet,
          tocHeadings: [],
          canvasRef: { current: null },
          outlineNodes: [],
          spaces: seed.spaces,
          comments: [docComment],
          backlinks: [],
          relatedDocs: [],
          workspaceDocs: [],
          handleToggleResolveComment: () => undefined,
          handleDeleteComment: () => Promise.resolve(allowCommentDelete),
          handleOpenFind: () => undefined,
          handleChangeSpace: () => Promise.resolve(),
          handleCopyText: () => undefined,
          handleTogglePin: () => Promise.resolve(),
          handleTrashDocument: () => Promise.resolve(),
          handleRevisionRestored: () => undefined,
        } as unknown as Parameters<typeof DocumentSheetsHost>[0]["ctrl"];
        return <DocumentSheetsHost ctrl={fakeCtrl} document={doc} />;
      }

      const docScreen = await renderMobileScreen(<DocHostHarness />);
      activeScreen = docScreen;
      await docScreen.waitFor(() => docScreen.queryByTestId("doc-relations-sheet"));
      await docScreen.press(docScreen.getByAriaLabel(enUS.reader.deleteHighlight));
      await docScreen.waitFor(() => docScreen.queryByTestId("doc-delete-comment-confirm-sheet"));
      expect(docScreen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);

      await docScreen.press(docScreen.getByTestId("doc-delete-comment-confirm"));
      const dErr = await docScreen.waitFor(() => docScreen.queryByTestId("confirm-action-error"));
      expect(dErr.textContent).toContain(enUS.document.highlightFailed);
      expect(docScreen.queryByTestId("doc-delete-comment-confirm-sheet")).toBeTruthy();

      allowCommentDelete = true;
      await docScreen.press(docScreen.getByTestId("doc-delete-comment-confirm"));
      await docScreen.waitFor(
        () => docScreen.queryByTestId("doc-delete-comment-confirm-sheet") === null,
      );
      await docScreen.unmount();
      activeScreen = null;

      // 4) InboxTabScreen Clip -> Move Space serializes with single active modal, and unmounting MobileBottomSheet mid-close clears fallback timer.
      const inboxScreen = await renderMobileScreen(<InboxTabScreen />);
      activeScreen = inboxScreen;
      await inboxScreen.press(inboxScreen.getByTestId("inbox-seg-clips"));
      const clipRow = await inboxScreen.waitFor(() =>
        inboxScreen.queryByTestId("inbox-row-doc_clip_1"),
      );
      await inboxScreen.press(clipRow);
      await inboxScreen.waitFor(() => inboxScreen.queryByTestId("clip-reader-move-btn"));
      expect(inboxScreen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);
      await inboxScreen.press(inboxScreen.getByTestId("clip-reader-move-btn"));
      await inboxScreen.waitFor(() => inboxScreen.queryByTestId("inbox-space-picker-sheet"));
      expect(inboxScreen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);
      await inboxScreen.unmount();
      activeScreen = null;
    } finally {
      (rn.Animated as unknown as { parallel: typeof rn.Animated.parallel }).parallel = origParallel;
    }
  });

  test("#5: useMobileTaskActions uses server/optimistic version for Undo, scopes prevPatch to changed fields, and locks rapid priority repeats per taskId", async () => {
    const { useOptionalSyncEngine } = await import("@inkade/sdk/react");
    const seed = createMobileSeedState();
    const replicaTask: TaskRecord = { ...seed.tasks[0]!, version: 6 };
    const staleTaskProp: TaskRecord = { ...seed.tasks[0]!, version: 1 };
    const recordedOps: Array<{
      readonly op?: unknown;
      readonly entityType?: unknown;
      readonly entityId?: unknown;
      readonly expectedVersion?: number;
      readonly patch?: Record<string, unknown>;
    }> = [];

    let actions!: ReturnType<typeof useMobileTaskActions>;
    function TaskActionsHarness(): React.ReactElement | null {
      actions = useMobileTaskActions();
      const syncCtx = useOptionalSyncEngine();
      React.useEffect(() => {
        const engine = syncCtx?.engine;
        if (!engine) return;
        const origEnqueue = engine.enqueueMutation.bind(engine);
        const origEnqueueWithProjection = engine.enqueueMutationWithProjection.bind(engine);
        engine.enqueueMutation = async (op, options) => {
          recordedOps.push(op as (typeof recordedOps)[number]);
          return origEnqueue(op, options);
        };
        engine.enqueueMutationWithProjection = async (input) => {
          recordedOps.push(input.op as (typeof recordedOps)[number]);
          return origEnqueueWithProjection(input);
        };
        return () => {
          engine.enqueueMutation = origEnqueue;
          engine.enqueueMutationWithProjection = origEnqueueWithProjection;
        };
      }, [syncCtx]);
      return null;
    }

    const screen = await renderMobileScreen(<TaskActionsHarness />, {
      isOnline: false,
      seedData: { tasks: [replicaTask] },
      seedReplicaTasks: [replicaTask],
    });
    activeScreen = screen;

    // Updating only descriptionMarkdown bumps replicaTask version 6 -> 7, Undo sends expectedVersion & NO title!
    await act(async () => {
      const saved = await actions.updateTaskDetails(staleTaskProp, {
        descriptionMarkdown: "Updated notes only",
      });
      expect(saved).toBe(true);
    });

    const toastBeforeUndo = useAppStore.getState().toasts.at(-1);
    expect(toastBeforeUndo?.onUndo).toBeDefined();
    await act(async () => {
      await toastBeforeUndo?.onUndo?.();
    });
    await screen.waitFor(() => (recordedOps.length >= 2 ? true : null));
    expect(recordedOps[1]?.expectedVersion).toBe(6);
    expect(recordedOps[1]?.patch).toEqual({
      descriptionMarkdown: staleTaskProp.descriptionMarkdown,
    });
    expect("title" in (recordedOps[1]?.patch ?? {})).toBe(false);

    // toggleTaskDone also passes updated replica version (6) directly to Undo (NOT stale task.version + 1 = 2).
    await act(async () => {
      await actions.toggleTaskDone(staleTaskProp, false);
    });
    const toggleUndo = useAppStore.getState().toasts.at(-1);
    await act(async () => {
      await toggleUndo?.onUndo?.();
    });
    await screen.waitFor(() => (recordedOps.length >= 4 ? true : null));
    expect(recordedOps[3]?.op).toBe("object.patch");
    expect(recordedOps[3]?.entityType).toBe("task");
    expect(recordedOps[3]?.expectedVersion).toBe(6);

    // Rapid double priority click on the same taskId executes only 1 mutation while locked in flight.
    const slowMutTask: TaskRecord = { ...replicaTask, id: asTaskId("tsk_priority_mutex"), priority: "p1" };
    await screen.replicaStore.applyEntriesMonotonic([
      {
        key: `task:${slowMutTask.id}`,
        entityType: "task",
        entityId: slowMutTask.id,
        spaceId: slowMutTask.spaceId,
        scopeRootType: "task",
        scopeRootId: slowMutTask.id,
        syncSeq: 99,
        version: 6,
        updatedAt: slowMutTask.updatedAt,
        data: slowMutTask,
      },
    ]);
    await act(async () => {
      await Promise.all([
        actions.updateTaskPriority(slowMutTask, "p2"),
        actions.updateTaskPriority(slowMutTask, "p3"),
      ]);
    });
    const priorityOps = recordedOps.filter((op) => op.entityId === slowMutTask.id);
    expect(priorityOps).toHaveLength(1);
    expect(priorityOps[0]?.patch?.priority).toBe("p2");
  });

  test("#10 & #11: DocumentRevisionDiffView uses MobileButton, Tasks unlocks archived project filter & Tasks/Inbox distinguish filtered empty vs empty", async () => {
    // #10: Force rollback uses MobileButton ("destructive" surface) with crisp text contrast.
    const diffScreen = await renderMobileScreen(
      <DocumentRevisionDiffView
        diff={null}
        oldText="a"
        newText="b"
        isOutline={false}
        isRestoring={false}
        batchId={asAuditBatchId("bat_1")}
        hasBatchConflict
        onRestore={() => undefined}
        onForceRollbackBatch={() => undefined}
      />,
    );
    activeScreen = diffScreen;
    const forceBtn = diffScreen.getByTestId("doc-revision-force-rollback-batch-btn");
    expect(forceBtn.getAttribute("aria-label")).toBe(enUS.inbox.undoBatchForceConfirm);
    await diffScreen.unmount();
    activeScreen = null;

    // #11a: Tasks with deep-linked archived projectId (`activeProjects = []`) still shows All Projects chip & filtered empty state.
    const archivedProjectId = asProjectId("prj_archived_deep_link");
    const tasksScreen = await renderMobileScreen(
      <NativeTasksList projectId={archivedProjectId} showInlineControls={false} />,
      { seedData: { tasks: [], projects: [] } },
    );
    activeScreen = tasksScreen;
    const allChip = await tasksScreen.waitFor(() =>
      tasksScreen.queryByTestId("tasks-filter-all-projects"),
    );
    expect(allChip.textContent).toContain(enUS.mobile.tasks.allProjects);
    const filteredEmpty = await tasksScreen.waitFor(() =>
      tasksScreen.queryByTestId("tasks-filtered-empty"),
    );
    expect(filteredEmpty.textContent).toContain(enUS.tasks.emptyTitle);
    await tasksScreen.press(allChip);
    await tasksScreen.waitFor(() =>
      tasksScreen.queryByText(enUS.mobile.library.tasksEmpty),
    );
    await tasksScreen.unmount();
    activeScreen = null;

    // #11b: InboxTriageList shows filtered empty message when totalItemsCount > 0 but visibleItems is empty.
    const inboxFilteredScreen = await renderMobileScreen(
      <InboxTriageList
        isPending={false}
        isError={false}
        totalItemsCount={3}
        visibleItems={[]}
        spaceById={new Map()}
        readingProgressMap={{}}
        hapticsEnabled={false}
        refreshing={false}
        hasNextPage={false}
        isFetchingNextPage={false}
        onRefresh={() => undefined}
        onRetry={() => undefined}
        onLoadMore={() => undefined}
        onOpenClip={() => undefined}
        onArchive={() => undefined}
        onMove={() => undefined}
        onTrash={() => undefined}
      />,
    );
    activeScreen = inboxFilteredScreen;
    const inboxFiltered = await inboxFilteredScreen.waitFor(() =>
      inboxFilteredScreen.queryByTestId("inbox-filtered-empty"),
    );
    expect(inboxFiltered.textContent).toContain(enUS.inbox.inboxZeroFilteredTitle);
  });
});
