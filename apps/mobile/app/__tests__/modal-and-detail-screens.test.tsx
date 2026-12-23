import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
  asEntityCommentId,
  asRevisionId,
  type BatchRollbackResult,
  type DocumentRecord,
  type RevisionDiffResult,
} from "@inkade/core";
import { enUS, getInkadeLocale, zhCN } from "@inkade/i18n";
import { CAPTURE_MORPH_MODES } from "../../src/lib/capture-intent.ts";
import { InkadeClient, inkadeQueryKeys, type FetchLike } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import React, { act, useMemo } from "react";
import { useAppStore } from "../../src/store/app-store.ts";
import { readKvString } from "../../src/storage/kv.ts";
import { MOBILE_KV_KEYS } from "../../src/storage/keys.ts";
import { ensureRnModuleMocks } from "../../src/test-utils/rn-module-mocks.ts";
import { createMockInkadeFetch } from "../../src/test-utils/rn-mock-client.ts";
import { createMobileSeedState } from "../../src/test-utils/rn-mock-fixtures.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../src/test-utils/rn-screen-harness.tsx";

let NativeDocumentDetailScreen: React.ComponentType;
let DocumentRevisionsSheet: React.ComponentType<{
  readonly visible: boolean;
  readonly document: ReturnType<typeof createMobileSeedState>["documents"][number];
  readonly onRestored?: ((restored: DocumentRecord) => void) | undefined;
  readonly onClose: () => void;
}>;
let DocumentRevisionDiffView: typeof import("../../src/editor/DocumentRevisionDiffView.tsx").DocumentRevisionDiffView;
let CaptureModalScreen: React.ComponentType;
let MobileTasksScreen: React.ComponentType;
let MobileSearchScreen: React.ComponentType;
let NativeSettingsScreen: React.ComponentType;
let SettingsAppearanceRoute: React.ComponentType;
let SettingsReadingRoute: React.ComponentType;
let SettingsWorkspaceRoute: React.ComponentType;
let SettingsCreateWorkspaceRoute: React.ComponentType;
let SettingsSyncRoute: React.ComponentType;
let SettingsConflictsRoute: React.ComponentType;
let SpaceHubRouteScreen: React.ComponentType;
let ProjectDetailRouteScreen: React.ComponentType;

let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  NativeDocumentDetailScreen = (await import("../doc/[docId].tsx")).default;
  DocumentRevisionsSheet = (await import("../../src/editor/DocumentRevisionsSheet.tsx")).DocumentRevisionsSheet;
  DocumentRevisionDiffView = (await import("../../src/editor/DocumentRevisionDiffView.tsx")).DocumentRevisionDiffView;
  CaptureModalScreen = (await import("../capture.tsx")).default;
  MobileTasksScreen = (await import("../(tabs)/tasks.tsx")).default;
  MobileSearchScreen = (await import("../search.tsx")).default;
  NativeSettingsScreen = (await import("../settings.tsx")).default;
  SettingsAppearanceRoute = (await import("../settings/appearance.tsx")).default;
  SettingsReadingRoute = (await import("../settings/reading.tsx")).default;
  SettingsWorkspaceRoute = (await import("../settings/workspace.tsx")).default;
  SettingsCreateWorkspaceRoute = (await import("../settings/create-workspace.tsx")).default;
  SettingsSyncRoute = (await import("../settings/sync.tsx")).default;
  SettingsConflictsRoute = (await import("../settings/conflicts.tsx")).default;
  SpaceHubRouteScreen = (await import("../space/[spaceId].tsx")).default;
  ProjectDetailRouteScreen = (await import("../project/[projectId].tsx")).default;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("Mobile native screens — Detail, Modals & Diagnostics (6/11)", () => {
  test("6. NativeDocumentDetailScreen renders chrome & canvas, toggles edit mode, and opens More + Revisions sheets", async () => {
    const screen = await renderMobileScreen(<NativeDocumentDetailScreen />, {
      routeParams: { docId: "doc_article_1" },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("mobile-document-detail-screen"));
    expect(screen.getByTestId("doc-read-header")).toBeTruthy();
    expect(screen.getByText("Mobile Architecture Blueprint")).toBeTruthy();

    const webViewHost = screen.getByTestId("doc-editor-canvas-webview");
    const webViewEl = webViewHost.querySelector("[data-uri]");
    expect(webViewEl?.getAttribute("data-uri")).toContain("/mobile-editor/doc_article_1");

    // Toggle into Edit mode and back to Read mode.
    await screen.press(screen.getByTestId("doc-header-edit-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-edit-header"));
    await screen.press(screen.getByTestId("doc-edit-done-btn"));
    await screen.waitFor(() => screen.queryByTestId("doc-read-header"));

    // Open More sheet -> navigate to Revisions sheet -> verify seeded snapshots render.
    await screen.press(screen.getByTestId("doc-header-more-btn"));
    const revisionsBtn = await screen.waitFor(() =>
      screen.queryByTestId("doc-more-revisions-btn"),
    );
    expect(screen.getByTestId("doc-more-sheet")).toBeTruthy();
    await screen.press(revisionsBtn);

    await screen.waitFor(() => screen.queryByTestId("doc-revisions-sheet"));
    await screen.waitFor(() => screen.queryByTestId("doc-revision-row-v2"));
    expect(screen.getByTestId("doc-revision-row-v1")).toBeTruthy();
  });

  test("6b. NativeDocumentDetailScreen revisions render inline diff, mark read, and restore/rollback", async () => {
    const seed = createMobileSeedState();
    const documents = seed.documents.map((doc) =>
      doc.id === "doc_article_1" ? { ...doc, unreadAgentUpdate: true } : doc,
    );
    const revisionsByDocId = {
      ...seed.revisionsByDocId,
      doc_article_1: (seed.revisionsByDocId.doc_article_1 ?? []).map((rev) =>
        rev.version === 1 ? { ...rev, batchId: asAuditBatchId("bat_agent_1") } : rev,
      ),
    };
    const screen = await renderMobileScreen(<NativeDocumentDetailScreen />, {
      routeParams: { docId: "doc_article_1" },
      seedData: { documents, revisionsByDocId },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("doc-header-more-btn"));
    await screen.press(screen.getByTestId("doc-header-more-btn"));
    await screen.press(await screen.waitFor(() => screen.queryByTestId("doc-more-revisions-btn")));
    await screen.waitFor(() => screen.queryByTestId("doc-revisions-sheet"));

    const markReadBtn = await screen.waitFor(() => screen.queryByTestId("doc-revision-mark-read-btn"));
    await screen.press(markReadBtn);
    await screen.waitFor(() =>
      screen.requests.some(
        (req) =>
          req.method === "POST" && req.path === "/api/v1/documents/doc_article_1/read-agent-update",
      ),
    );
    await screen.waitFor(() => screen.queryByTestId("doc-revision-mark-read-btn") === null);

    await screen.press(screen.getByTestId("doc-revision-row-v1"));
    const diffCard = await screen.waitFor(() => screen.queryByTestId("doc-revision-diff-preview"));
    expect(diffCard.textContent).toContain("Initial outline.");
    expect(screen.getByTestId("thread-diff-preview")).toBeTruthy();
    expect(screen.getByTestId("doc-revision-restore-btn")).toBeTruthy();

    await screen.press(screen.getByTestId("doc-revision-rollback-batch-btn"));
    await screen.waitFor(() =>
      screen.requests.some(
        (req) =>
          req.method === "POST" &&
          req.path === "/api/v1/audit/batches/bat_agent_1/rollback",
      ),
    );
    await screen.waitFor(() => screen.queryByTestId("doc-revisions-sheet") === null);

    await screen.press(screen.getByTestId("doc-header-more-btn"));
    await screen.press(await screen.waitFor(() => screen.queryByTestId("doc-more-revisions-btn")));
    await screen.waitFor(() => screen.queryByTestId("doc-revisions-sheet"));
    await screen.press(await screen.waitFor(() => screen.queryByTestId("doc-revision-row-v1")));
    await screen.waitFor(() => screen.queryByTestId("doc-revision-restore-btn"));
    await screen.press(screen.getByTestId("doc-revision-restore-btn"));
    await screen.waitFor(() =>
      screen.requests.some(
        (req) =>
          req.method === "POST" &&
          req.path === "/api/v1/documents/doc_article_1/revisions/1/restore",
      ),
    );
    await screen.waitFor(() => screen.queryByTestId("doc-revisions-sheet") === null);
  });

  test("6c. DocumentRevisionsSheet resets selectedRevision on close, reopen, and document switch", async () => {
    const seed = createMobileSeedState();
    const clipDocId = asDocumentId("doc_clip_1");
    const documents = seed.documents.map((doc) =>
      doc.id === clipDocId
        ? {
            ...doc,
            version: 3,
            contentMarkdown: "Clip v3 content.",
            contentText: "Clip v3 content.",
            excerpt: "Clip v3 content.",
          }
        : doc,
    );
    const revisionsByDocId = {
      ...seed.revisionsByDocId,
      [clipDocId]: [
        {
          id: asRevisionId("rev_clip_3"),
          documentId: clipDocId,
          version: 3,
          contentMarkdown: "Clip v3 content.",
          changeSummary: "Clip v3",
          actorType: "human" as const,
          actorId: null,
          createdAt: "2026-12-08T09:00:00.000Z",
        },
      ],
    };
    interface SheetHarnessState {
      readonly visible: boolean;
      readonly docId: string;
    }
    let setSheetState!: React.Dispatch<React.SetStateAction<SheetHarnessState>>;
    let closeCalls = 0;
    function SheetHarness(): React.ReactElement {
      const [state, setState] = React.useState<SheetHarnessState>({
        visible: true,
        docId: "doc_article_1",
      });
      setSheetState = setState;
      const doc = documents.find((candidate) => candidate.id === state.docId)!;
      return (
        <DocumentRevisionsSheet
          visible={state.visible}
          document={doc}
          onClose={() => {
            closeCalls += 1;
          }}
        />
      );
    }

    const screen = await renderMobileScreen(<SheetHarness />, {
      seedData: { documents, revisionsByDocId },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("doc-revision-row-v1"));
    await screen.press(screen.getByTestId("doc-revision-row-v1"));
    await screen.waitFor(() => screen.queryByTestId("doc-revision-diff-preview"));
    expect(screen.queryByTestId("doc-revision-diff-preview")?.textContent).toContain(
      "Initial outline.",
    );

    // Triggering onClose clears the selected revision even before the parent flips visible.
    const sheet = screen.getByTestId("doc-revisions-sheet");
    const closeBtn = sheet.querySelector(`[aria-label="${enUS.mobile.common.close}"]`);
    expect(closeBtn).not.toBeNull();
    await screen.press(closeBtn!);
    expect(closeCalls).toBe(1);
    await screen.waitFor(() => screen.queryByTestId("doc-revision-diff-preview") === null);

    // Hiding and reopening the sheet must not resurrect the previous selection.
    await screen.press(screen.getByTestId("doc-revision-row-v1"));
    await screen.waitFor(() => screen.queryByTestId("doc-revision-diff-preview"));
    await act(async () => {
      setSheetState((prev) => ({ ...prev, visible: false }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await screen.waitFor(() => screen.queryByTestId("doc-revisions-sheet") === null);
    await act(async () => {
      setSheetState((prev) => ({ ...prev, visible: true }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await screen.waitFor(() => screen.queryByTestId("doc-revision-row-v1"));
    expect(screen.queryByTestId("doc-revision-diff-preview")).toBeNull();

    // Switching documents clears the old revision and never issues a mismatched diff query.
    await screen.press(screen.getByTestId("doc-revision-row-v1"));
    await screen.waitFor(() => screen.queryByTestId("doc-revision-diff-preview"));
    await act(async () => {
      setSheetState((prev) => ({ ...prev, docId: "doc_clip_1" }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await screen.waitFor(() => screen.queryByTestId("doc-revision-row-v3"));
    expect(screen.queryByTestId("doc-revision-diff-preview")).toBeNull();
    expect(
      screen.requests.some(
        (req) =>
          req.path === "/api/v1/documents/doc_clip_1/revisions/diff" &&
          req.search.includes("from=1"),
      ),
    ).toBe(false);

    // Switching back to the original document must not restore the stale selection either.
    await act(async () => {
      setSheetState((prev) => ({ ...prev, docId: "doc_article_1" }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await screen.waitFor(() => screen.queryByTestId("doc-revision-row-v1"));
    expect(screen.queryByTestId("doc-revision-diff-preview")).toBeNull();
  });

  test("6d. NativeDocumentDetailScreen opens relations annotations sheet automatically when commentId deep link param is set", async () => {
    const seed = createMobileSeedState();
    const secondComment = {
      ...seed.entityComments[0]!,
      id: asEntityCommentId("cmt_mobile_second"),
      bodyMarkdown: "Unfocused secondary annotation",
    };
    const screen = await renderMobileScreen(<NativeDocumentDetailScreen />, {
      routeParams: { docId: "doc_article_1", commentId: "cmt_mobile_1" },
      seedData: { entityComments: [...seed.entityComments, secondComment] },
    });
    activeScreen = screen;

    const sheet = await screen.waitFor(() => screen.queryByTestId("doc-relations-sheet"));
    expect(sheet.textContent).toContain("Keep this invariant verified in CI.");
    expect(sheet.textContent).toContain("Unfocused secondary annotation");
  });

  test("6e. DocumentRevisionsSheet handles load error retry, conflict rollback without cache invalidation + force option, restore cache sync, and precomputed hunks fast path", async () => {
    const seed = createMobileSeedState();
    const targetDoc = seed.documents.find((doc) => doc.id === "doc_article_1")!;
    const batchId = asAuditBatchId("bat_conflict_1");
    seed.revisionsByDocId[targetDoc.id] = (seed.revisionsByDocId[targetDoc.id] ?? []).map((rev) =>
      rev.version === 1 ? { ...rev, batchId } : rev,
    );

    let failRevisionsList = true;
    let rollbackPhase: "conflict" | "force_ok" = "conflict";
    const rollbackPayloads: Array<{ readonly force?: boolean | undefined }> = [];
    const restoredDoc: DocumentRecord = {
      ...targetDoc,
      version: 9,
      title: "Restored Snapshot Title",
      contentMarkdown: "Restored snapshot content",
      contentText: "Restored snapshot content",
    };
    const conflictResult: BatchRollbackResult = {
      batchId,
      rolledBackCount: 0,
      skippedAlreadyReversedCount: 0,
      conflicts: [
        {
          target: { entityType: "document", entityId: targetDoc.id },
          targetTitle: targetDoc.title,
          conflictReason: "Human edited after batch",
          conflictingAuditIds: [asAuditLogId("aud_human_1")],
          latestHumanEditAt: "2026-12-09T10:00:00.000Z",
        },
      ],
      items: [],
    };
    const forceSuccessResult: BatchRollbackResult = {
      batchId,
      rolledBackCount: 1,
      skippedAlreadyReversedCount: 0,
      conflicts: [],
      items: [
        {
          auditLogId: asAuditLogId("aud_rb_force_1"),
          target: { entityType: "document", entityId: targetDoc.id },
          rollbackAuditLog: {
            id: asAuditLogId("aud_rb_force_1"),
            workspaceId: targetDoc.workspaceId,
            principalKind: "user",
            tokenId: null,
            tokenName: null,
            transport: "rest",
            action: "document.rollback",
            resource: `document:${targetDoc.id}`,
            spaceId: targetDoc.spaceId,
            entityType: "document",
            entityId: targetDoc.id,
            decision: "allowed",
            reason: null,
            summary: null,
            batchId,
            executionMode: "autonomous",
            reversible: false,
            reversedByAuditId: null,
            createdAt: "2026-12-09T10:01:00.000Z",
          },
          document: { ...targetDoc, version: 8, title: "Forced Rollback Title" },
        },
      ],
    };

    const baseFetch = createMockInkadeFetch(seed);
    const customFetch: FetchLike = (input, init) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(rawUrl);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "GET" && url.pathname === `/api/v1/documents/${targetDoc.id}/revisions`) {
        if (failRevisionsList) {
          return Promise.resolve(
            new Response(JSON.stringify({ code: "INTERNAL", message: "boom" }), { status: 500 }),
          );
        }
      }
      if (method === "POST" && url.pathname === `/api/v1/audit/batches/${batchId}/rollback`) {
        const parsed =
          typeof init?.body === "string" && init.body.length > 0
            ? (JSON.parse(init.body) as { readonly force?: boolean | undefined })
            : {};
        rollbackPayloads.push(parsed);
        return Promise.resolve(
          new Response(
            JSON.stringify(rollbackPhase === "conflict" && !parsed.force ? conflictResult : forceSuccessResult),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (method === "POST" && url.pathname === `/api/v1/documents/${targetDoc.id}/revisions/1/restore`) {
        return Promise.resolve(
          new Response(JSON.stringify({ document: restoredDoc }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return baseFetch(input, init);
    };

    function RevisionsWithCustomClient({
      visible,
      onClose,
    }: {
      readonly visible: boolean;
      readonly onClose: () => void;
    }): React.ReactElement {
      const queryClient = useQueryClient();
      const customClient = useMemo(
        () =>
          new InkadeClient({
            baseUrl: "https://mock.inkade.test",
            token: "tok_mobile_test",
            preferJsonAttachmentUpload: true,
            fetch: customFetch,
          }),
        [],
      );
      return (
        <InkadeSdkProvider client={customClient} queryClient={queryClient}>
          <DocumentRevisionsSheet visible={visible} document={targetDoc} onClose={onClose} />
        </InkadeSdkProvider>
      );
    }

    const screen = await renderMobileScreen(
      <RevisionsWithCustomClient visible onClose={() => undefined} />,
      { seedData: { documents: seed.documents, revisionsByDocId: seed.revisionsByDocId } },
    );
    activeScreen = screen;
    screen.queryClient.setQueryDefaults(inkadeQueryKeys.document(targetDoc.id), {
      gcTime: 60_000,
    });

    // 1. Error state renders explicit retry view instead of misleading "empty versions" message.
    const errView = await screen.waitFor(() => screen.queryByTestId("doc-revisions-error"));
    expect(errView.textContent).toContain(enUS.inspector.loadFailed);
    expect(screen.queryByText(enUS.inspector.noRevisionsTitle)).toBeNull();

    // Retry recovers list cleanly.
    failRevisionsList = false;
    await screen.press(screen.getByAriaLabel(enUS.mobile.common.retry));
    await screen.waitFor(() => screen.queryByTestId("doc-revision-row-v1"));

    // 2. Rollback returning conflicts skips query invalidation and reveals explicit force action.
    await screen.press(screen.getByTestId("doc-revision-row-v1"));
    await screen.waitFor(() => screen.queryByTestId("doc-revision-rollback-batch-btn"));
    const invalidateSpy = spyOn(screen.queryClient, "invalidateQueries");
    try {
      await screen.press(screen.getByTestId("doc-revision-rollback-batch-btn"));
      await screen.waitFor(() => screen.queryByTestId("doc-revision-force-rollback-batch-btn"));
      expect(invalidateSpy).not.toHaveBeenCalled();

      // Confirm explicit second-step force rollback.
      rollbackPhase = "force_ok";
      await screen.press(screen.getByTestId("doc-revision-force-rollback-batch-btn"));
      await screen.waitFor(
        () =>
          screen.queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(targetDoc.id))
            ?.title === "Forced Rollback Title",
      );
      expect(rollbackPayloads.some((body) => body.force === true)).toBe(true);
    } finally {
      invalidateSpy.mockRestore();
    }

    // 3. restoreMutation updates document cache immediately on success.
    await screen.unmount();
    activeScreen = null;
    const restoreScreen = await renderMobileScreen(
      <RevisionsWithCustomClient visible onClose={() => undefined} />,
      { seedData: { documents: seed.documents, revisionsByDocId: seed.revisionsByDocId } },
    );
    activeScreen = restoreScreen;
    restoreScreen.queryClient.setQueryDefaults(inkadeQueryKeys.document(targetDoc.id), {
      gcTime: 60_000,
    });
    await restoreScreen.waitFor(() => restoreScreen.queryByTestId("doc-revision-row-v1"));
    await restoreScreen.press(restoreScreen.getByTestId("doc-revision-row-v1"));
    await restoreScreen.waitFor(() => restoreScreen.queryByTestId("doc-revision-restore-btn"));
    await restoreScreen.press(restoreScreen.getByTestId("doc-revision-restore-btn"));
    await restoreScreen.waitFor(
      () =>
        restoreScreen.queryClient.getQueryData<DocumentRecord>(
          inkadeQueryKeys.document(targetDoc.id),
        )?.version === 9,
    );
    await restoreScreen.unmount();
    activeScreen = null;

    // 4. DocumentRevisionDiffView renders precomputed diff.hunks without re-diffing oldText/newText,
    // and falls back when diff.hunks is absent.
    const precomputedDiff: RevisionDiffResult = {
      additions: 1,
      deletions: 1,
      unifiedPatch: "@@ -1,1 +1,1 @@\n-Server Hunk Old\n+Server Hunk New\n",
      hunks: [
        {
          oldStart: 1,
          oldLines: 1,
          newStart: 1,
          newLines: 1,
          lines: ["-Server Hunk Old", "+Server Hunk New"],
        },
      ],
    };
    const hunkScreen = await renderMobileScreen(
      <DocumentRevisionDiffView
        diff={precomputedDiff}
        oldText="IGNORED_FULL_OLD_BODY"
        newText="IGNORED_FULL_NEW_BODY"
        isOutline={false}
        isRestoring={false}
        onRestore={() => undefined}
      />,
    );
    activeScreen = hunkScreen;
    const card = await hunkScreen.waitFor(() => hunkScreen.queryByTestId("doc-revision-diff-preview"));
    expect(card.textContent).toContain("Server Hunk Old");
    expect(card.textContent).toContain("Server Hunk New");
    expect(card.textContent).not.toContain("IGNORED_FULL_OLD_BODY");
    expect(card.textContent).not.toContain("IGNORED_FULL_NEW_BODY");
    await hunkScreen.unmount();
    activeScreen = null;

    const fallbackScreen = await renderMobileScreen(
      <DocumentRevisionDiffView
        diff={null}
        oldText="Fallback Line Before"
        newText="Fallback Line After"
        isOutline={false}
        isRestoring={false}
        onRestore={() => undefined}
      />,
    );
    activeScreen = fallbackScreen;
    const fallbackCard = await fallbackScreen.waitFor(() =>
      fallbackScreen.queryByTestId("doc-revision-diff-preview"),
    );
    expect(fallbackCard.textContent).toContain("Fallback Line Before");
    expect(fallbackCard.textContent).toContain("Fallback Line After");
  });

  test("7. CaptureModalScreen renders the morph bar, fills text, and submits an inbox capture", async () => {
    const screen = await renderMobileScreen(<CaptureModalScreen />, {
      routeParams: { target: "inbox", text: "Captured insight from native modal #mobile" },
    });
    activeScreen = screen;

    expect(screen.getByTestId("capture-cancel-btn")).toBeTruthy();
    expect(screen.getByTestId("capture-morph-bar")).toBeTruthy();
    expect(screen.getByTestId("capture-single-layer-dock")).toBeTruthy();
    expect(screen.queryByTestId("capture-dual-layer-dock")).toBeNull();
    expect(screen.queryByTestId("capture-target-switcher-btn")).toBeNull();
    expect(screen.getAllByTestId("capture-format-capsule")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-dock-space-pill")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-media-capsule")).toHaveLength(1);
    expect(screen.getByTestId("capture-morph-note").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("capture-morph-note").textContent).toContain(
      enUS.mobile.capture.morphNote,
    );
    expect(screen.getByTestId("capture-morph-task").textContent).toContain(
      enUS.mobile.capture.morphTask,
    );
    expect(screen.getAllByTestId("capture-media-photo")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-media-file")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-media-voice")).toHaveLength(1);

    // Morph selection lives exclusively in the header; legacy target tabs are gone.
    for (const morph of CAPTURE_MORPH_MODES) {
      expect(screen.getAllByTestId(`capture-morph-${morph}`)).toHaveLength(1);
      expect(screen.getAllByTestId(`capture-dock-target-${morph}`)).toHaveLength(0);
    }

    const titleInput = (await screen.waitFor(() =>
      screen.queryByTestId("capture-inline-title-input"),
    )) as HTMLInputElement;

    await screen.press(screen.getByTestId("capture-dock-space-pill"));
    const researchChip = await screen.waitFor(() => screen.queryByText("Research"));
    const researchBtn = researchChip.closest("button") ?? researchChip;
    await screen.press(researchBtn);

    const bodyInput = screen.getByAriaLabel(enUS.mobile.capture.contentLabel) as HTMLTextAreaElement;
    await screen.changeText(titleInput, "Mobile Field Capture");
    await screen.changeText(bodyInput, "Captured insight from native modal #mobile");
    expect(bodyInput.value).toContain("Captured insight from native modal #mobile");

    const submitBtn = screen.getByTestId("capture-submit-btn");
    expect(submitBtn.getAttribute("aria-label")).toBe(enUS.mobile.capture.submitBtn);
    expect((submitBtn as HTMLButtonElement).disabled).toBe(false);
    await screen.press(submitBtn);

    await screen.waitFor(() => screen.routerCalls.some((c) => c.method === "back"));
    expect(
      screen.routerCalls.some(
        (call) =>
          typeof call.target === "string" && call.target.startsWith("/doc/"),
      ),
    ).toBe(false);
    const mutations = await screen.outboxStore.listMutations();
    expect(
      mutations.some((m) => m.op.op === "object.upsert" && m.op.entityType === "document") ||
        screen.requests.some((r) => r.path === "/api/v1/sync/push"),
    ).toBe(true);
  });

  test("7b. Capture clip URL mode omits the format capsule and keeps the single-layer space dock", async () => {
    const screen = await renderMobileScreen(<CaptureModalScreen />, {
      routeParams: { target: "clip", url: "https://inkade.app/docs" },
    });
    activeScreen = screen;

    expect(screen.getAllByTestId("capture-morph-bar")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-single-layer-dock")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-dual-layer-dock")).toHaveLength(0);
    expect(screen.getAllByTestId("capture-media-capsule")).toHaveLength(1);
    for (const morph of CAPTURE_MORPH_MODES) {
      expect(screen.getAllByTestId(`capture-morph-${morph}`)).toHaveLength(1);
      expect(screen.getAllByTestId(`capture-dock-target-${morph}`)).toHaveLength(0);
    }
    expect(screen.getAllByTestId("capture-dock-space-pill")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-format-capsule")).toHaveLength(0);
    expect(screen.getByText(enUS.mobile.capture.urlLabel)).toBeTruthy();
    expect(screen.getByTestId("capture-morph-note").getAttribute("aria-selected")).toBe("true");
    const urlInput = screen.getByTestId("capture-url-input") as HTMLInputElement;
    expect(urlInput.value).toBe("https://inkade.app/docs");

    await screen.press(screen.getByTestId("capture-morph-task"));
    await screen.waitFor(() => screen.queryByTestId("capture-content-input"));
    expect(screen.getByTestId("capture-morph-task").getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByText(enUS.mobile.capture.urlLabel)).toBeNull();
    expect(screen.getAllByTestId("capture-format-capsule")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-dock-space-pill")).toHaveLength(1);
  });

  test("7c. Capture article morph mode creates an article document and replaces modal with /doc/[docId]?mode=edit", async () => {
    const screen = await renderMobileScreen(<CaptureModalScreen />);
    activeScreen = screen;

    await screen.press(screen.getByTestId("capture-morph-article"));
    await screen.waitFor(
      () => screen.getByTestId("capture-morph-article").getAttribute("aria-selected") === "true",
    );
    await screen.changeText(
      screen.getByTestId("capture-content-input") as HTMLTextAreaElement,
      "Architecture overview\n\nSection body",
    );
    await screen.press(screen.getByTestId("capture-submit-btn"));

    const docRoute = await screen.waitFor(() =>
      screen.routerCalls.find(
        (call) =>
          call.method === "replace" &&
          typeof call.target === "string" &&
          /^\/doc\/.+\?mode=edit$/.test(call.target),
      ),
    );
    expect(docRoute).toBeTruthy();
  });

  test("7d. CaptureModalScreen wires daily note options toggle to reveal and edit tags without showing space pill", async () => {
    const screen = await renderMobileScreen(<CaptureModalScreen />);
    activeScreen = screen;

    expect(screen.queryByTestId("capture-dock-space-pill")).toBeNull();
    expect(screen.queryByTestId("capture-options-card")).toBeNull();
    await screen.press(screen.getByTestId("capture-options-toggle"));
    const tagsInput = (await screen.waitFor(() =>
      screen.queryByTestId("capture-tags-input"),
    )) as HTMLInputElement;
    await screen.changeText(tagsInput, "research, daily");
    expect((screen.getByTestId("capture-tags-input") as HTMLInputElement).value).toBe(
      "research, daily",
    );
  });

  test("8. MobileTasksScreen renders seeded tasks grouped by bucket and triggers completion toggle", async () => {
    const screen = await renderMobileScreen(<MobileTasksScreen />);
    activeScreen = screen;

    expect(screen.getByTestId("tasks-header")).toBeTruthy();
    await screen.waitFor(() => screen.queryByText("Ship mobile component test suite"));
    expect(screen.getByText("Verify zero cross-test pollution")).toBeTruthy();

    // Toggle completion on the open task checkbox.
    const checkBtn = screen.getByAriaLabel(
      enUS.tasks.toggleTaskAria.replace("{{title}}", "Ship mobile component test suite"),
    );
    expect(checkBtn.getAttribute("aria-checked")).toBe("false");
    await screen.press(checkBtn);

    await screen.waitFor(() => {
      const updated = screen.getByAriaLabel(
        enUS.tasks.toggleTaskAria.replace("{{title}}", "Ship mobile component test suite"),
      );
      return updated.getAttribute("aria-checked") === "true";
    });
    const mutations = await screen.outboxStore.listMutations();
    expect(
      mutations.some((m) => m.op.op === "object.patch" && m.op.entityType === "task") ||
        screen.requests.some((r) => r.path === "/api/v1/sync/push"),
    ).toBe(true);
  });

  test("9. MobileSearchScreen types query and renders merged remote + local SQLite FTS5 search results", async () => {
    const screen = await renderMobileScreen(<MobileSearchScreen />, {
      seedSqliteDocs: [
        {
          id: asDocumentId("doc_local_fts_1"),
          title: "Offline SQLite FTS5 Guide",
          contentMarkdown: "Fulltext index works offline on mobile devices.",
        },
      ],
    });
    activeScreen = screen;

    const searchInput = screen.getByTestId("search-text-input") as HTMLInputElement;
    await screen.changeText(searchInput, "Architecture");
    await screen.waitFor(() => screen.queryByText("Mobile Architecture Blueprint"));
    expect(screen.requests.some((r) => r.path === "/api/v1/search")).toBe(true);

    // Query local FTS5 document and verify merged search hits include it.
    await screen.changeText(searchInput, "FTS5");
    await screen.waitFor(() => screen.queryByText("Offline SQLite FTS5 Guide"));

    // Clear search resets input.
    await screen.press(screen.getByTestId("search-clear-btn"));
    expect(searchInput.value).toBe("");
  });

  test("10. NativeSettingsScreen navigates via Stack routes to Appearance, Reading & Workspace without modal sheets", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />);
    activeScreen = screen;

    expect(screen.getByTestId("settings-hub-screen")).toBeTruthy();
    expect(screen.getByTestId("settings-workspace-header-card").textContent).toContain("Personal HQ");
    expect(screen.getByTestId("settings-appearance-row")).toBeTruthy();
    expect(screen.getByTestId("settings-reading-row")).toBeTruthy();
    expect(screen.getByTestId("settings-sync-health-row")).toBeTruthy();
    await screen.press(screen.getByTestId("settings-advanced-details-toggle"));
    expect(
      await screen.waitFor(() => screen.queryByTestId("settings-connection-telemetry-card")),
    ).toBeTruthy();
    expect(screen.getByText(enUS.mobile.settings.switchServerBtn)).toBeTruthy();

    await screen.press(screen.getByTestId("settings-appearance-row"));
    await screen.press(screen.getByTestId("settings-reading-row"));
    await screen.press(screen.getByTestId("settings-workspace-header-card"));
    expect(screen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(0);
    expect(screen.routerCalls.some((c) => c.target === "/settings/appearance")).toBe(true);
    expect(screen.routerCalls.some((c) => c.target === "/settings/reading")).toBe(true);
    expect(screen.routerCalls.some((c) => c.target === "/settings/workspace")).toBe(true);
    await screen.unmount();
    activeScreen = null;

    // Appearance Stack route: selects Sage accent cleanly without skin picker or modals.
    const appearanceScreen = await renderMobileScreen(<SettingsAppearanceRoute />);
    activeScreen = appearanceScreen;
    expect(appearanceScreen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(0);
    const sageChip = appearanceScreen.getByTestId("settings-accent-chip-sage");
    await appearanceScreen.press(sageChip);
    await appearanceScreen.waitFor(() => sageChip.getAttribute("aria-selected") === "true");
    expect(appearanceScreen.queryByTestId("settings-skin-entry-row")).toBeNull();
    await appearanceScreen.unmount();
    activeScreen = null;

    // Reading Stack route: renders specimen preview without modal overlay.
    const readingScreen = await renderMobileScreen(<SettingsReadingRoute />);
    activeScreen = readingScreen;
    expect(readingScreen.getByTestId("settings-font-specimen-card")).toBeTruthy();
    await readingScreen.unmount();
    activeScreen = null;

    // Workspace Stack route: lists workspaces and switches active workspace.
    const wsScreen = await renderMobileScreen(<SettingsWorkspaceRoute />);
    activeScreen = wsScreen;
    await wsScreen.waitFor(() => wsScreen.queryByTestId("settings-workspace-card"));
    expect(wsScreen.getByTestId("settings-workspace-row-ws_main").textContent).toContain("Personal HQ");
    expect(wsScreen.getByTestId("settings-workspace-row-ws_team").textContent).toContain("Enterprise Ops");
    await wsScreen.press(wsScreen.getByTestId("settings-workspace-row-ws_team"));
    await wsScreen.waitFor(() => useAppStore.getState().activeWorkspaceId === "ws_team");
  });

  test("10b. NativeSettingsScreen switches language with KV persistence and Sync route exposes dead letters + clear-cache action", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />, { locale: "en-US" });
    activeScreen = screen;

    await screen.press(screen.getByTestId("settings-language-zh-CN"));
    await screen.waitFor(() => getInkadeLocale() === "zh-CN");
    expect(readKvString(MOBILE_KV_KEYS.locale)).toBe("zh-CN");
    await screen.waitFor(() => screen.queryByText(zhCN.mobile.settings.groupSyncHealth));
    await screen.press(screen.getByTestId("settings-sync-health-row"));
    expect(screen.routerCalls.some((c) => c.target === "/settings/sync")).toBe(true);
    await screen.unmount();
    activeScreen = null;

    const syncScreen = await renderMobileScreen(<SettingsSyncRoute />, {
      locale: "zh-CN",
      seedDeadLetters: [
        {
          mutationId: "mut_dl_modal_1",
          clientId: "cli_mobile_test",
          clientSeq: 1,
          partitionKey: "doc:doc_article_1",
          dependsOn: [],
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: asDocumentId("doc_article_1"),
            patch: { title: "Blocked Offline Draft" },
          },
          errorCode: "FORBIDDEN",
          errorMessage: "Scope denied write to archived space",
          failedAt: "2026-12-08T09:10:00.000Z",
          retryable: false,
        },
      ],
    });
    activeScreen = syncScreen;
    expect(syncScreen.getByTestId("settings-sync-telemetry-card").textContent).toContain(
      zhCN.mobile.offline.deadLetterSectionLabel,
    );
    await syncScreen.waitFor(() =>
      syncScreen.queryByText(zhCN.mobile.offline.errorPermissionDenied),
    );
    expect(syncScreen.queryByText("Scope denied write to archived space")).toBeNull();
    expect(syncScreen.getByAriaLabel(zhCN.mobile.settings.holdClearCacheBtn)).toBeTruthy();
  });

  test("10c. Settings create-workspace/conflicts Stack routes and Space Hub / Project Detail routes render cleanly", async () => {
    const createWsScreen = await renderMobileScreen(<SettingsCreateWorkspaceRoute />);
    activeScreen = createWsScreen;
    expect(createWsScreen.getByTestId("settings-create-workspace-screen")).toBeTruthy();
    expect(createWsScreen.getByTestId("settings-create-workspace-name-input")).toBeTruthy();
    await createWsScreen.unmount();
    activeScreen = null;

    const conflictsScreen = await renderMobileScreen(<SettingsConflictsRoute />);
    activeScreen = conflictsScreen;
    expect(conflictsScreen.getByTestId("settings-conflicts-screen")).toBeTruthy();
    await conflictsScreen.unmount();
    activeScreen = null;

    const spaceScreen = await renderMobileScreen(<SpaceHubRouteScreen />, {
      routeParams: { spaceId: "spc_research" },
    });
    activeScreen = spaceScreen;
    await spaceScreen.waitFor(() => spaceScreen.queryByTestId("space-hub-screen"));
    expect(spaceScreen.getByText("Research")).toBeTruthy();
    await spaceScreen.unmount();
    activeScreen = null;

    const projectScreen = await renderMobileScreen(<ProjectDetailRouteScreen />, {
      routeParams: { projectId: "prj_mobile" },
    });
    activeScreen = projectScreen;
    await projectScreen.waitFor(() => projectScreen.queryByTestId("project-detail-screen"));
    expect(projectScreen.getByText("Enterprise Mobile Kernel")).toBeTruthy();
  });

});

describe("Mobile standalone screens — connection guard & Android bottom safe-area shield", () => {
  afterEach(async () => {
    if (activeScreen) {
      await activeScreen.unmount();
      activeScreen = null;
    }
  });

  test("12. tasks, doc detail, search, space, project and settings Stack routes redirect to /connect when unconfigured", async () => {
    const screens: ReadonlyArray<{ readonly name: string; readonly element: React.ReactElement }> = [
      { name: "tasks", element: <MobileTasksScreen /> },
      { name: "doc", element: <NativeDocumentDetailScreen /> },
      { name: "search", element: <MobileSearchScreen /> },
      { name: "space", element: <SpaceHubRouteScreen /> },
      { name: "project", element: <ProjectDetailRouteScreen /> },
      { name: "settings", element: <NativeSettingsScreen /> },
      { name: "settings-appearance", element: <SettingsAppearanceRoute /> },
      { name: "settings-reading", element: <SettingsReadingRoute /> },
      { name: "settings-workspace", element: <SettingsWorkspaceRoute /> },
      { name: "settings-create-workspace", element: <SettingsCreateWorkspaceRoute /> },
      { name: "settings-sync", element: <SettingsSyncRoute /> },
      { name: "settings-conflicts", element: <SettingsConflictsRoute /> },
    ];

    for (const entry of screens) {
      const screen = await renderMobileScreen(entry.element, { connected: false });
      activeScreen = screen;

      const redirect = screen.queryByTestId("expo-router-redirect");
      expect(redirect).not.toBeNull();
      expect(redirect!.getAttribute("data-href")).toBe("/connect");
      // The screen body must never be rendered while unconfigured.
      expect(screen.queryByTestId("tasks-header")).toBeNull();
      expect(screen.queryByTestId("settings-hub-screen")).toBeNull();
      expect(screen.queryByTestId("search-text-input")).toBeNull();

      await screen.unmount();
      activeScreen = null;
    }
  });

  test("13. settings keeps a connected screen and renders a smooth-dissolve bottom safe-area shield", async () => {
    const screen = await renderMobileScreen(<NativeSettingsScreen />);
    activeScreen = screen;

    expect(screen.queryByTestId("expo-router-redirect")).toBeNull();
    expect(screen.getByTestId("settings-hub-screen")).toBeTruthy();
    expect(screen.getByTestId("settings-workspace-header-card")).toBeTruthy();
    // react-native-safe-area-context mock reports bottom inset 34 (Android gesture nav pill).
    const shield = screen.getByTestId("settings-bottom-safe-shield");
    expect(shield).toBeTruthy();
    expect(shield.querySelector("linearGradient")).not.toBeNull();
    expect(shield.querySelectorAll("stop").length).toBeGreaterThanOrEqual(3);
  });
});
