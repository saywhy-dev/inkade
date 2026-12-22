import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { SyncEngine, type OutboxMutationRecord } from "@inkade/sync-engine";
import { createMobileSeedState } from "../test-utils/rn-mock-fixtures.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";

let InboxTabScreen: typeof import("../../app/(tabs)/inbox.tsx").default;
let MobileTasksTabScreen: typeof import("../../app/(tabs)/tasks.tsx").default;
let TaskDetailRouteScreen: typeof import("../../app/task/[taskId].tsx").default;
let NativeDocumentDetailScreen: typeof import("../../app/doc/[docId].tsx").default;
let LibraryTrashList: typeof import("../features/library/LibraryTrashList.tsx").LibraryTrashList;
let ConflictResolutionContent: typeof import("../features/settings/ConflictResolutionContent.tsx").ConflictResolutionContent;

let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  InboxTabScreen = (await import("../../app/(tabs)/inbox.tsx")).default;
  MobileTasksTabScreen = (await import("../../app/(tabs)/tasks.tsx")).default;
  TaskDetailRouteScreen = (await import("../../app/task/[taskId].tsx")).default;
  NativeDocumentDetailScreen = (await import("../../app/doc/[docId].tsx")).default;
  ({ LibraryTrashList } = await import("../features/library/LibraryTrashList.tsx"));
  ({ ConflictResolutionContent } = await import(
    "../features/settings/ConflictResolutionContent.tsx"
  ));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("Wave 3D Task 3.1 — ActionSafetyPolicy mobile parity", () => {
  test("task priority updates show Undo toast and revert priority, while task delete opens single-layer ConfirmActionSheet", async () => {
    const listScreen = await renderMobileScreen(<MobileTasksTabScreen />);
    activeScreen = listScreen;

    const row = await listScreen.waitFor(() => listScreen.queryByTestId("task-row-tsk_mobile_open"));
    await listScreen.press(row);
    expect(listScreen.routerCalls).toContainEqual({
      method: "push",
      target: "/task/tsk_mobile_open",
    });
    await listScreen.unmount();
    activeScreen = null;

    const screen = await renderMobileScreen(<TaskDetailRouteScreen />, {
      routeParams: { taskId: "tsk_mobile_open" },
    });
    activeScreen = screen;
    await screen.waitFor(() => screen.queryByTestId("task-detail-priority-p2"));

    // Change priority from seeded p1 -> p2 -> toast shows Undo and task updates.
    await screen.press(screen.getByTestId("task-detail-priority-p2"));
    await screen.waitFor(() => screen.queryByText(enUS.mobile.tasks.priorityUpdatedToast));
    expect(screen.seedState.tasks.find((t) => t.id === "tsk_mobile_open")?.priority).toBe("p2");

    // Tap Undo -> reverts priority to original p1.
    await screen.press(screen.getByTestId("global-toast-undo-btn"));
    await screen.waitFor(() =>
      screen.seedState.tasks.find((t) => t.id === "tsk_mobile_open")?.priority === "p1",
    );

    // Delete task -> opens ConfirmActionSheet on top of full-screen detail (single Modal).
    await screen.press(screen.getByTestId("task-detail-delete-btn"));
    await screen.waitFor(() => screen.queryByTestId("task-detail-delete-confirm-sheet"));
    expect(screen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);

    // Cancel closes ConfirmActionSheet cleanly.
    await screen.press(screen.getByTestId("task-detail-delete-cancel-btn"));
    await screen.waitFor(() => screen.queryByTestId("task-detail-delete-confirm-sheet") === null);

    // Confirm delete removes task from active list.
    await screen.press(screen.getByTestId("task-detail-delete-btn"));
    await screen.waitFor(() => screen.queryByTestId("task-detail-delete-confirm-sheet"));
    await screen.press(screen.getByTestId("task-detail-delete-confirm-btn"));
    await screen.waitFor(() => screen.queryByText(enUS.tasks.deleteSuccessToast));
    expect(screen.seedState.tasks.find((t) => t.id === "tsk_mobile_open")?.trashedAt).not.toBeNull();
  });

  test("MobileTaskDetailScreen supports inline title and notes editing with Undo toast", async () => {
    const screen = await renderMobileScreen(<TaskDetailRouteScreen />, {
      routeParams: { taskId: "tsk_mobile_open" },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("task-detail-title-edit-btn"));

    // Edit title -> saves & shows Undo toast.
    await screen.press(screen.getByTestId("task-detail-title-edit-btn"));
    await screen.changeText(
      screen.getByPlaceholder(enUS.tasks.detailTitlePlaceholder),
      "Updated Mobile Kernel Spec",
    );
    await screen.press(screen.getByTestId("task-detail-title-save-btn"));
    await screen.waitFor(() => screen.queryByText(enUS.mobile.tasks.detailsSavedToast));
    expect(screen.seedState.tasks.find((t) => t.id === "tsk_mobile_open")?.title).toBe(
      "Updated Mobile Kernel Spec",
    );

    // Tap Undo -> reverts title back to original seeded title.
    await screen.press(screen.getByTestId("global-toast-undo-btn"));
    await screen.waitFor(
      () =>
        screen.seedState.tasks.find((t) => t.id === "tsk_mobile_open")?.title ===
        "Ship mobile component test suite",
    );

    // Edit notes -> saves & shows Undo toast.
    await screen.press(screen.getByTestId("task-detail-notes-edit-btn"));
    await screen.changeText(
      screen.getByPlaceholder(enUS.mobile.library.taskNotesPlaceholder),
      "Verified with single-layer ConfirmActionSheet.",
    );
    await screen.press(screen.getByTestId("task-detail-notes-save-btn"));
    await screen.waitFor(() => screen.queryByText(enUS.mobile.tasks.detailsSavedToast));
    expect(screen.seedState.tasks.find((t) => t.id === "tsk_mobile_open")?.descriptionMarkdown).toBe(
      "Verified with single-layer ConfirmActionSheet.",
    );
  });

  test("inbox archive shows optional 'Leave a note' action opening single-layer InboxArchiveNoteSheet", async () => {
    const screen = await renderMobileScreen(<InboxTabScreen />);
    activeScreen = screen;

    await screen.press(screen.getByTestId("inbox-seg-clips"));
    const clipRow = await screen.waitFor(() => screen.queryByTestId("inbox-row-doc_clip_1"));
    await screen.press(clipRow);
    const archiveBtn = await screen.waitFor(() => screen.queryByTestId("clip-reader-archive-btn"));
    await screen.press(archiveBtn);

    await screen.waitFor(() => screen.queryByText(enUS.mobile.inbox.archivedUndo));
    const actionBtn = screen.getByTestId("global-toast-action-btn");
    expect(actionBtn.textContent).toContain(enUS.inbox.archiveLeaveNoteAction);

    await screen.press(actionBtn);
    await screen.waitFor(() => screen.queryByTestId("inbox-archive-note-sheet"));
    expect(screen.queryByTestId("clip-reader-triage-dock")).toBeNull();

    await screen.changeText(
      screen.getByPlaceholder(enUS.mobile.inbox.archiveNotePlaceholder),
      "Revisit after release",
    );
    await screen.press(screen.getByTestId("inbox-archive-note-save-btn"));

    await screen.waitFor(() => screen.queryByText(enUS.document.saved));
    await screen.waitFor(() => screen.queryByTestId("inbox-archive-note-sheet") === null);
    const updatedClip = screen.seedState.documents.find((d) => d.id === "doc_clip_1");
    expect(updatedClip?.triage?.noteMarkdown).toBe("Revisit after release");
  });

  test("document annotation delete swaps to ConfirmActionSheet without nesting sheets", async () => {
    const screen = await renderMobileScreen(<NativeDocumentDetailScreen />, {
      routeParams: { docId: "doc_article_1", commentId: "cmt_mobile_1" },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("doc-relations-sheet"));
    await screen.press(screen.getByAriaLabel(enUS.reader.deleteHighlight));

    await screen.waitFor(() => screen.queryByTestId("doc-delete-comment-confirm-sheet"));
    expect(screen.queryByTestId("doc-relations-sheet")).toBeNull();

    await screen.press(screen.getByTestId("doc-delete-comment-cancel"));
    await screen.waitFor(() => screen.queryByTestId("doc-relations-sheet"));

    await screen.press(screen.getByAriaLabel(enUS.reader.deleteHighlight));
    await screen.waitFor(() => screen.queryByTestId("doc-delete-comment-confirm-sheet"));
    await screen.press(screen.getByTestId("doc-delete-comment-confirm"));

    await screen.waitFor(() => screen.queryByText(enUS.document.highlightDeleted));
    expect(screen.seedState.entityComments.some((c) => c.id === "cmt_mobile_1")).toBe(false);
  });

  test("conflict resolution confirms via single-layer ConfirmActionSheet before overwriting", async () => {
    const conflictRecord: OutboxMutationRecord = {
      mutationId: "mut_conflict_1",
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
        contentMarkdown: "Local draft content",
        contentSha256: "sha256_mock_conflict",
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
        localContentMarkdown: "Local draft content",
        serverContentMarkdown: "Server authoritative content",
      },
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    };

    const screen = await renderMobileScreen(
      <ConflictResolutionContent />,
      { seedOutboxRecords: [conflictRecord] },
    );
    activeScreen = screen;

    const keepLocalBtn = await screen.waitFor(() =>
      screen.getByAriaLabel(enUS.mobile.settings.conflictKeepLocal),
    );
    await screen.press(keepLocalBtn);

    const confirmSheet = await screen.waitFor(() =>
      screen.queryByTestId("conflict-resolve-confirm-sheet"),
    );
    expect(confirmSheet.textContent).toContain(enUS.mobile.settings.conflictKeepLocalDesc);

    await screen.press(screen.getByTestId("conflict-resolve-confirm-btn"));
    await screen.waitFor(() => screen.queryByText(enUS.mobile.settings.conflictResolved));
    const afterRecords = await screen.outboxStore.listMutations();
    expect(afterRecords.some((r) => r.status === "conflict")).toBe(false);
  });

  test("library trash respects denyHardDelete=true fail-closed policy and requires ConfirmActionSheet when allowed", async () => {
    const baseSeed = createMobileSeedState();

    // Case 1a: admin with denyHardDelete = true -> fail-closed.
    const deniedScreen = await renderMobileScreen(
      <LibraryTrashList spaceId={null} spaceById={new Map()} />,
      {
        seedData: {
          whoami: {
            ...baseSeed.whoami,
            scope: { ...baseSeed.whoami.scope, permission: "admin", denyHardDelete: true },
            effectiveSummary: {
              ...baseSeed.whoami.effectiveSummary,
              permission: "admin",
              denyHardDelete: true,
            },
          },
        },
      },
    );
    activeScreen = deniedScreen;

    await deniedScreen.waitFor(() => deniedScreen.queryByTestId("trash-row-doc_trashed_1"));
    expect(deniedScreen.queryByTestId("trash-hard-delete-blocked-badge")).toBeTruthy();
    expect(deniedScreen.queryByTestId("trash-hard-delete-doc_trashed_1")).toBeNull();
    await deniedScreen.unmount();
    activeScreen = null;

    // Case 1b: write permission even when denyHardDelete = false -> fail-closed.
    const writeDeniedScreen = await renderMobileScreen(
      <LibraryTrashList spaceId={null} spaceById={new Map()} />,
      {
        seedData: {
          whoami: {
            ...baseSeed.whoami,
            scope: { ...baseSeed.whoami.scope, permission: "write", denyHardDelete: false },
            effectiveSummary: {
              ...baseSeed.whoami.effectiveSummary,
              permission: "write",
              denyHardDelete: false,
            },
          },
        },
      },
    );
    activeScreen = writeDeniedScreen;

    await writeDeniedScreen.waitFor(() =>
      writeDeniedScreen.queryByTestId("trash-row-doc_trashed_1"),
    );
    expect(writeDeniedScreen.queryByTestId("trash-hard-delete-blocked-badge")).toBeTruthy();
    expect(writeDeniedScreen.queryByTestId("trash-hard-delete-doc_trashed_1")).toBeNull();
    await writeDeniedScreen.unmount();
    activeScreen = null;

    // Case 2: permission = admin & denyHardDelete = false & online -> destructive ConfirmActionSheet.
    const allowedScreen = await renderMobileScreen(
      <LibraryTrashList
        spaceId={null}
        spaceById={new Map([[asSpaceId("spc_research"), baseSeed.spaces[1]!]])}
      />,
      {
        seedData: {
          whoami: {
            ...baseSeed.whoami,
            scope: { ...baseSeed.whoami.scope, permission: "admin", denyHardDelete: false },
            effectiveSummary: {
              ...baseSeed.whoami.effectiveSummary,
              permission: "admin",
              denyHardDelete: false,
            },
          },
        },
      },
    );
    activeScreen = allowedScreen;

    const deleteBtn = await allowedScreen.waitFor(() =>
      allowedScreen.queryByTestId("trash-hard-delete-doc_trashed_1"),
    );
    expect(allowedScreen.queryByTestId("trash-hard-delete-blocked-badge")).toBeNull();

    await allowedScreen.press(deleteBtn);
    await allowedScreen.waitFor(() => allowedScreen.queryByTestId("trash-hard-delete-confirm-sheet"));
    await allowedScreen.press(allowedScreen.getByTestId("trash-hard-delete-confirm-btn"));

    await allowedScreen.waitFor(() => allowedScreen.queryByText(enUS.trash.hardDeletedToast));
    expect(allowedScreen.seedState.documents.some((d) => d.id === "doc_trashed_1")).toBe(false);
    expect(
      allowedScreen.requests.some(
        (r) =>
          r.method === "DELETE" &&
          r.path === "/api/v1/documents/doc_trashed_1" &&
          r.search.includes("hard=true"),
      ),
    ).toBe(true);
  });

  test("library trash rolls back optimistic undo state when re-trash fails", async () => {
    const proto = SyncEngine.prototype;
    const origEnqueueDesc = Object.getOwnPropertyDescriptor(proto, "enqueueMutationWithProjection");
    const origFn = origEnqueueDesc?.value as typeof proto.enqueueMutationWithProjection | undefined;
    if (!origFn) throw new Error("Missing enqueueMutationWithProjection");
    Object.defineProperty(proto, "enqueueMutationWithProjection", {
      configurable: true,
      writable: true,
      value(this: SyncEngine, input: Parameters<typeof proto.enqueueMutationWithProjection>[0]) {
        if (input.op.op === "object.lifecycle" && input.op.transition === "trash") {
          return Promise.reject(new Error("Permission revoked"));
        }
        return origFn.call(this, input);
      },
    });
    try {
      const screen = await renderMobileScreen(
        <LibraryTrashList spaceId={null} spaceById={new Map()} />,
      );
      activeScreen = screen;

      const restoreBtn = await screen.waitFor(() =>
        screen.queryByTestId("trash-restore-doc_trashed_1"),
      );
      await screen.press(restoreBtn);
      await screen.waitFor(() => screen.queryByText(enUS.trash.restoredToast));
      expect(screen.queryByTestId("trash-row-doc_trashed_1")).toBeNull();

      const undoBtn = await screen.waitFor(() => screen.queryByTestId("global-toast-undo-btn"));
      await screen.press(undoBtn);
      await screen.waitFor(() => screen.queryByText(enUS.common.unknownError));
      expect(screen.queryByText("Permission revoked")).toBeNull();
      expect(screen.queryByTestId("trash-row-doc_trashed_1")).toBeNull();
    } finally {
      if (origEnqueueDesc) {
        Object.defineProperty(proto, "enqueueMutationWithProjection", origEnqueueDesc);
      }
    }
  });
});
